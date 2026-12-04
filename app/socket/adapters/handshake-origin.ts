// app/socket/adapters/handshake-origin.ts
// Adapters for the Socket.IO handshake check (app/security/socket-origin.ts):
// - an engine.io `allowRequest` hook that refuses, from the headers alone,
//   handshakes that can never be valid (answered with 403);
// - a namespace middleware that runs after the session middleware and
//   requires the page token (app/security/socket-token.ts) from browser
//   handshakes whose Origin is not listed. It has to be a middleware: the token travels in the
//   Socket.IO CONNECT packet's `auth` payload, which engine.io's
//   `allowRequest` never sees, and the session is loaded only at CONNECT.
//   No connection handler runs for a socket the middleware refuses.

import type { IncomingMessage } from 'node:http'
import type { Socket } from 'socket.io'
import { createNamespacedDebug } from '../../logger.js'
import type { StructuredLogger } from '../../logging/structured-logger.js'
import {
  buildSocketOriginPolicy,
  classifySocketOrigin,
  evaluateSocketHandshake,
  type SocketHandshakeRejected,
  type SocketOriginRequest
} from '../../security/socket-origin.js'

const debug = createNamespacedDebug('socket:origin')

/** Longest Origin value written to a log entry. */
const MAX_LOGGED_ORIGIN_LENGTH = 200

const FETCH_METADATA_PREFIX = 'sec-fetch-'

/** Message the client receives in `connect_error` for a refused socket. */
export const HANDSHAKE_FORBIDDEN_MESSAGE = 'Forbidden'

/** engine.io's `allowRequest` callback signature. */
export type AllowRequest = (
  req: IncomingMessage,
  callback: (err: string | null | undefined, success: boolean) => void
) => void

/** Socket.IO namespace middleware signature. */
export type SocketMiddleware = (socket: Socket, next: (err?: Error) => void) => void

export interface HandshakeCheckDeps {
  readonly logger: StructuredLogger
}

/** What the token check needs besides the logger. */
export interface HandshakeTokenDeps extends HandshakeCheckDeps {
  /** The session secret, which signs handshake tokens. Without it only session-stored tokens work. */
  readonly tokenSecret: string | undefined
  /** Signed token lifetime on an empty session (the session timeout). */
  readonly tokenMaxAgeMs: number
  readonly now: () => number
}

type HandshakeSession = Record<string, unknown> & { socketToken?: unknown }

const headerString = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

function extractOriginRequest(req: IncomingMessage): SocketOriginRequest {
  return {
    origin: headerString(req.headers.origin),
    secFetchSite: headerString(req.headers['sec-fetch-site']),
    hasFetchMetadata: Object.keys(req.headers).some((name) =>
      name.startsWith(FETCH_METADATA_PREFIX)
    )
  }
}

// Set by the session middleware registered before the token check
function readSession(req: IncomingMessage): HandshakeSession | undefined {
  return (req as IncomingMessage & { session?: HandshakeSession }).session
}

/** A stored session has enumerable data besides its cookie; a new one has only the cookie. */
function sessionHasData(session: HandshakeSession | undefined): boolean {
  return session !== undefined && Object.keys(session).some((key) => key !== 'cookie')
}

function readPresentedToken(auth: unknown): unknown {
  if (typeof auth !== 'object' || auth === null) {
    return undefined
  }
  return (auth as { token?: unknown }).token
}

function logRejection(
  logger: StructuredLogger,
  req: IncomingMessage,
  request: SocketOriginRequest,
  rejection: SocketHandshakeRejected
): void {
  const origin = request.origin === undefined
    ? null
    : request.origin.slice(0, MAX_LOGGED_ORIGIN_LENGTH)
  const clientIp = req.socket.remoteAddress
  // Named fields only: never the cookie, the token or any credential.
  const result = logger.warn({
    event: 'socket_origin_rejected',
    message: 'Socket.IO handshake rejected by origin check',
    context: {
      subsystem: 'security',
      status: 'failure',
      reason: `socket_origin_${rejection.step}`,
      ...(clientIp === undefined ? {} : { clientIp })
    },
    data: {
      path: (req.url ?? '').split('?')[0] ?? '',
      origin,
      secFetchSite: request.secFetchSite ?? null,
      step: rejection.step
    }
  })
  if (!result.ok) {
    debug('Failed to emit socket origin rejection log: %O', result.error)
  }
}

/**
 * engine.io `allowRequest` hook for one Socket.IO server. engine.io calls it
 * for every handshake, polling or WebSocket; a refusal answers 403.
 */
export function createHandshakeOriginCheck(
  origins: readonly string[],
  deps: HandshakeCheckDeps
): AllowRequest {
  const policy = buildSocketOriginPolicy(origins)
  return (req, callback) => {
    const request = extractOriginRequest(req)
    const decision = classifySocketOrigin(request, policy)
    if (decision.ok) {
      callback(null, true)
      return
    }
    logRejection(deps.logger, req, request, decision.error)
    callback(HANDSHAKE_FORBIDDEN_MESSAGE, false)
  }
}

/**
 * Namespace middleware for one Socket.IO server. Register it after the
 * session middleware: it reads the token stored in the handshake's session.
 */
export function createHandshakeTokenCheck(
  origins: readonly string[],
  deps: HandshakeTokenDeps
): SocketMiddleware {
  const policy = buildSocketOriginPolicy(origins)
  return (socket, next) => {
    const request = extractOriginRequest(socket.request)
    const session = readSession(socket.request)
    const decision = evaluateSocketHandshake(
      {
        ...request,
        presentedToken: readPresentedToken(socket.handshake.auth),
        token: {
          sessionToken: session?.socketToken,
          sessionHasData: sessionHasData(session),
          secret: deps.tokenSecret,
          nowMs: deps.now(),
          maxAgeMs: deps.tokenMaxAgeMs
        }
      },
      policy
    )
    if (decision.ok) {
      next()
      return
    }
    logRejection(deps.logger, socket.request, request, decision.error)
    next(new Error(HANDSHAKE_FORBIDDEN_MESSAGE))
  }
}
