// app/socket/adapters/connection-admission.ts
// Engine.IO side of the connection limits (app/services/connection-limits.ts):
// - a check run from `allowRequest`, which refuses a handshake (403) before
//   Engine.IO creates a connection, when its client or the gateway is full;
// - a listener on the Engine.IO server that holds a slot for every
//   connection until it closes, and closes at once a connection that
//   slipped past the check while another handshake took the last slot.
// Refusals are logged as `socket_limit`, at most once per interval per
// limit, with the number refused since the last record.
//
// With http.trustProxy unset, a TCP peer that is loopback, private, ULA or
// link-local is most likely a reverse proxy, and every visitor would share
// its address; the per-client cap is then not applied (the total still
// is), and one `security_posture` warning says so.

import type { IncomingMessage } from 'node:http'
import { createNamespacedDebug } from '../../logger.js'
import type { StructuredLogger } from '../../logging/structured-logger.js'
import type { TrustProxySetting } from '../../types/config.js'
import { getClientAddressResolver } from '../../utils/client-address.js'
import { clientKeyFor, isLocalOrPrivateAddress } from '../../utils/client-key.js'
import { isTrustProxyEnabled } from '../../config/trust-proxy.js'
import type { ConnectionLedger, ConnectionRefusal } from '../../services/connection-limits.js'
import { CONNECTION_LIMITS } from '../../constants/core.js'

const debug = createNamespacedDebug('socket:connections')

/** Message engine.io sends with the 403 for a refused handshake */
export const CONNECTIONS_REFUSED_MESSAGE = 'Too many connections'

const REFUSAL_MESSAGES: ReadonlyMap<ConnectionRefusal, string> = new Map<ConnectionRefusal, string>([
  ['connections_total', 'Socket.IO connection refused: the gateway holds its most connections'],
  ['connections_per_client', 'Socket.IO connection refused: this client holds its most connections'],
  ['connections_pre_login', 'Socket.IO connection refused: the most connections that have not logged in are open'],
  [
    'connections_pre_login_replaced',
    'Closed the oldest Socket.IO connection that has not logged in, for a new one'
  ]
])

/** Key for a request with no peer address (it cannot be told apart) */
const UNKNOWN_CLIENT = 'unknown'

/** What the admission needs from an Engine.IO connection */
export interface EngineConnection {
  readonly request: IncomingMessage
  once(event: 'close', listener: () => void): unknown
  close(): unknown
}

/** What the admission needs from an Engine.IO server */
export interface EngineServerLike {
  on(event: 'connection', listener: (connection: EngineConnection) => void): unknown
}

export interface ConnectionAdmissionDeps {
  readonly ledger: ConnectionLedger
  readonly http: { readonly trustProxy?: TrustProxySetting }
  readonly logger: StructuredLogger
  readonly now?: () => number
  readonly logIntervalMs?: number
  /** Whether one more connection that has not logged in fits (app/services/pre-login-limit.ts) */
  readonly preLoginRoom?: () => boolean
  /** Close the oldest connection that has not logged in; false when there is none */
  readonly preLoginMakeRoom?: () => boolean
}

export interface ConnectionAdmission {
  /** Whether a handshake may go ahead; logs a refusal */
  check(req: IncomingMessage): boolean
  /** Hold a slot for every connection the Engine.IO server opens */
  attach(engine: EngineServerLike): void
}

interface ClientOfRequest {
  readonly key: string
  readonly address: string | null
  /** False when the per-client cap does not apply (a likely proxy, untrusted) */
  readonly perClient: boolean
}

/**
 * Whether the per-client cap applies to a peer: always with http.trustProxy
 * set; without it, not to a loopback, private, ULA or link-local peer, which
 * is most likely a reverse proxy that every visitor would share. Pure function.
 */
export function perClientCapApplies(
  peerAddress: string,
  trustProxy: TrustProxySetting | undefined
): boolean {
  return isTrustProxyEnabled(trustProxy) || !isLocalOrPrivateAddress(peerAddress)
}

/** The client a request comes from, resolved with http.trustProxy */
function clientOf(req: IncomingMessage, http: ConnectionAdmissionDeps['http']): ClientOfRequest {
  const peerAddress = req.socket.remoteAddress
  if (peerAddress === undefined || peerAddress === '') {
    return { key: UNKNOWN_CLIENT, address: null, perClient: true }
  }
  const forwardedFor = req.headers['x-forwarded-for']
  const resolved = getClientAddressResolver(http)({
    peerAddress,
    ...(forwardedFor === undefined ? {} : { forwardedFor })
  })
  return {
    key: clientKeyFor(resolved.address),
    address: resolved.address,
    perClient: perClientCapApplies(peerAddress, http.trustProxy)
  }
}

/** Logs, once, that the per-client cap is off for peers that look like a proxy */
function createProxyPostureWarning(logger: StructuredLogger): (client: ClientOfRequest) => void {
  let warned = false
  return (client) => {
    if (client.perClient || warned) {
      return
    }
    warned = true
    const result = logger.warn({
      event: 'security_posture',
      message:
        'Per-address Socket.IO connection limit is off: connections come from a loopback or private ' +
        'address, which looks like a reverse proxy, and http.trustProxy is not set',
      context: { status: 'failure', reason: 'socket_per_client_limit_off' },
      data: {
        configKey: 'http.trustProxy',
        remediation:
          'Set http.trustProxy (WEBSSH2_HTTP_TRUST_PROXY) to the proxy so each visitor is limited ' +
          'by its own address; ssh.maxTotalSockets still applies'
      }
    })
    if (!result.ok) {
      debug('Failed to emit security posture warning: %O', result.error)
    }
  }
}

interface RefusalWindow {
  lastLoggedAt: number | null
  pending: number
}

/** Logs refusals at most once per interval per limit, with counts */
class RefusalLog {
  private readonly windows = new Map<ConnectionRefusal, RefusalWindow>()

  constructor(
    private readonly logger: StructuredLogger,
    private readonly ledger: ConnectionLedger,
    private readonly now: () => number,
    private readonly intervalMs: number
  ) {}

  note(refusal: ConnectionRefusal, client: ClientOfRequest): void {
    const window = this.windows.get(refusal) ?? { lastLoggedAt: null, pending: 0 }
    this.windows.set(refusal, window)
    window.pending++
    const now = this.now()
    if (window.lastLoggedAt !== null && now - window.lastLoggedAt < this.intervalMs) {
      return
    }
    const refused = window.pending
    window.pending = 0
    window.lastLoggedAt = now
    const result = this.logger.warn({
      event: 'socket_limit',
      message: REFUSAL_MESSAGES.get(refusal) ?? 'Socket.IO connection refused',
      context: {
        subsystem: 'security',
        status: 'failure',
        reason: refusal,
        ...(client.address === null ? {} : { clientIp: client.address })
      },
      data: {
        limit: refusal,
        refused,
        open_total: this.ledger.total(),
        max_total: this.ledger.limits.maxTotal,
        max_per_client: this.ledger.limits.maxPerClient
      }
    })
    if (!result.ok) {
      debug('Failed to emit connection refusal log: %O', result.error)
    }
  }
}

/** The connection admission for one gateway, shared by its Socket.IO servers */
export function createConnectionAdmission(deps: ConnectionAdmissionDeps): ConnectionAdmission {
  const now = deps.now ?? Date.now
  const log = new RefusalLog(
    deps.logger,
    deps.ledger,
    now,
    deps.logIntervalMs ?? CONNECTION_LIMITS.REFUSAL_LOG_INTERVAL_MS
  )
  const warnPosture = createProxyPostureWarning(deps.logger)
  return {
    check(req) {
      const client = clientOf(req, deps.http)
      warnPosture(client)
      const decision = deps.ledger.check(client.key, client.perClient)
      if (!decision.ok) {
        log.note(decision.error, client)
        return false
      }
      if (deps.preLoginRoom?.() !== false) {
        return true
      }
      // Full: the oldest connection that has not logged in gives way, so
      // holding every place needs constant new connections
      if (deps.preLoginMakeRoom?.() === true) {
        log.note('connections_pre_login_replaced', client)
        return true
      }
      log.note('connections_pre_login', client)
      return false
    },
    attach(engine) {
      engine.on('connection', (connection) => {
        const client = clientOf(connection.request, deps.http)
        const slot = deps.ledger.acquire(client.key, client.perClient)
        if (!slot.ok) {
          log.note(slot.error, client)
          connection.close()
          return
        }
        connection.once('close', slot.value)
      })
    }
  }
}
