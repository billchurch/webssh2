/**
 * Open Socket.IO connections, per client and in total.
 *
 * Every Engine.IO connection (SSH and telnet servers alike) holds a slot
 * from the moment its handshake is accepted until it closes, logged in or
 * not. A handshake is refused before any connection exists when its client
 * already holds `maxPerClient` slots, or the gateway holds `maxTotal`.
 * Clients are keyed by address (IPv6 by /64), resolved with
 * `http.trustProxy` like everything else in the socket layer. The
 * per-client cap is skipped where every client would share one address:
 * see app/socket/adapters/connection-admission.ts.
 *
 * The decision is a pure function; ConnectionLedger keeps the counts.
 *
 * @module services/connection-limits
 */

import type { Config } from '../types/config.js'
import type { Result } from '../types/result.js'
import { err, ok } from '../utils/result.js'
import { CONNECTION_LIMITS } from '../constants/core.js'

export interface ConnectionLimits {
  /** Open connections one client (address, IPv6 /64) may hold */
  readonly maxPerClient: number
  /** Open connections the gateway holds at most */
  readonly maxTotal: number
}

/** Why a connection was refused; also the `limit` field of its log record */
export type ConnectionRefusal =
  | 'connections_per_client'
  | 'connections_total'
  | 'connections_pre_login'
  /** Not a refusal: the oldest connection without a login was closed for a new one */
  | 'connections_pre_login_replaced'

export interface OpenConnections {
  /** Connections the client holds now */
  readonly client: number
  /** Connections the gateway holds now */
  readonly total: number
}

/**
 * Whether one more connection fits. `perClient` false skips the per-client
 * cap (the total still applies). Pure function.
 */
export function decideConnection(
  open: OpenConnections,
  limits: ConnectionLimits,
  perClient = true
): Result<void, ConnectionRefusal> {
  if (open.total >= limits.maxTotal) {
    return err('connections_total')
  }
  if (perClient && open.client >= limits.maxPerClient) {
    return err('connections_per_client')
  }
  return ok(undefined)
}

/** The limits from config, with defaults */
export function resolveConnectionLimits(config: {
  readonly ssh?: Partial<Config['ssh']> | undefined
}): ConnectionLimits {
  return {
    maxPerClient: config.ssh?.maxSocketsPerClient ?? CONNECTION_LIMITS.MAX_SOCKETS_PER_CLIENT,
    maxTotal: config.ssh?.maxTotalSockets ?? CONNECTION_LIMITS.MAX_TOTAL_SOCKETS
  }
}

/** Counts open connections per client key and in total */
export class ConnectionLedger {
  private readonly perClient = new Map<string, number>()
  private open = 0

  constructor(readonly limits: ConnectionLimits) {}

  /** Whether `clientKey` may open one more connection now; `perClient` as in decideConnection */
  check(clientKey: string, perClient = true): Result<void, ConnectionRefusal> {
    return decideConnection(
      { client: this.perClient.get(clientKey) ?? 0, total: this.open },
      this.limits,
      perClient
    )
  }

  /**
   * Take a slot for `clientKey` when it fits. The returned function gives
   * it back; calling it more than once does nothing.
   */
  acquire(clientKey: string, perClient = true): Result<() => void, ConnectionRefusal> {
    const decision = this.check(clientKey, perClient)
    if (!decision.ok) {
      return decision
    }
    this.perClient.set(clientKey, (this.perClient.get(clientKey) ?? 0) + 1)
    this.open++
    let released = false
    return ok(() => {
      if (released) {
        return
      }
      released = true
      this.release(clientKey)
    })
  }

  /** Connections open in total */
  total(): number {
    return this.open
  }

  /** Connections `clientKey` holds */
  heldBy(clientKey: string): number {
    return this.perClient.get(clientKey) ?? 0
  }

  private release(clientKey: string): void {
    const held = this.perClient.get(clientKey) ?? 0
    if (held <= 1) {
      this.perClient.delete(clientKey)
    } else {
      this.perClient.set(clientKey, held - 1)
    }
    this.open = Math.max(0, this.open - 1)
  }
}
