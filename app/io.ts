import type { Server as HttpServer } from 'node:http'
import type { RequestHandler } from 'express'
import { Server as SocketIOServer } from 'socket.io'
import { createAppStructuredLogger, createNamespacedDebug } from './logger.js'
import { CONNECTION_LIMITS, DEFAULTS, TELNET_DEFAULTS } from './constants/index.js'
import type { Config } from './types/config.js'
import type { StructuredLogger } from './logging/structured-logger.js'
import {
  createHandshakeOriginCheck,
  createHandshakeTokenCheck,
  type AllowRequest,
  type HandshakeTokenDeps
} from './socket/adapters/handshake-origin.js'
import {
  CONNECTIONS_REFUSED_MESSAGE,
  type ConnectionAdmission
} from './socket/adapters/connection-admission.js'
import type { PreLoginLimit } from './services/pre-login-limit.js'
import { createWebSocketEngine, type WebSocketEngine } from './socket/adapters/websocket-engine.js'

const debug = createNamespacedDebug('app')

/** Dependencies of the handshake check. */
export interface SocketIODeps {
  readonly logger?: StructuredLogger
  /** Session secret, which signs handshake tokens. Without it only session-stored tokens work. */
  readonly tokenSecret?: string
  /** Signed token lifetime on an empty session; defaults to the default session timeout. */
  readonly tokenMaxAgeMs?: number
  /** Connection limits, shared by the SSH and telnet servers; none without it */
  readonly admission?: ConnectionAdmission
  /** The smaller message limit before login; none without it */
  readonly preLogin?: PreLoginLimit | undefined
}

/**
 * The origin check, then the connection limits: both refuse a handshake
 * (403) before engine.io creates a connection.
 */
function composeAllowRequest(originCheck: AllowRequest, admission: ConnectionAdmission | undefined): AllowRequest {
  if (admission === undefined) {
    return originCheck
  }
  return (req, callback) => {
    originCheck(req, (error, success) => {
      if (!success) {
        callback(error, false)
        return
      }
      if (admission.check(req)) {
        callback(null, true)
        return
      }
      callback(CONNECTIONS_REFUSED_MESSAGE, false)
    })
  }
}

/**
 * The server-wide message size: the pre-login limit when there is one, so
 * every new transport (an upgrade probe included) starts there
 */
function bufferSizeOption(deps: SocketIODeps): { maxHttpBufferSize?: number } {
  return deps.preLogin === undefined ? {} : { maxHttpBufferSize: deps.preLogin.serverMaxHttpBufferSize() }
}

/**
 * Engine.IO's WebSocket server: closed WebSockets are destroyed after a
 * short wait, and one message may arrive in a bounded number of TCP reads
 * (the pre-login number until a login raises it)
 */
function wsEngineOption(deps: SocketIODeps): { wsEngine: WebSocketEngine } {
  return {
    wsEngine: createWebSocketEngine(
      deps.preLogin === undefined
        ? CONNECTION_LIMITS.MAX_MESSAGE_CHUNKS
        : CONNECTION_LIMITS.PRE_LOGIN_MAX_MESSAGE_CHUNKS
    )
  }
}

/** Connection limits and the pre-login message limit on this server's connections */
function attachConnectionGuards(io: SocketIOServer, deps: SocketIODeps): void {
  deps.admission?.attach(io.engine)
  deps.preLogin?.attach(io.engine)
}

function resolveTokenDeps(deps: SocketIODeps, logger: StructuredLogger): HandshakeTokenDeps {
  return {
    logger,
    tokenSecret: deps.tokenSecret,
    tokenMaxAgeMs: deps.tokenMaxAgeMs ?? DEFAULTS.SESSION_TIMEOUT_MS,
    now: () => Date.now()
  }
}

function useSessionAndHandshakeCheck(
  io: SocketIOServer,
  sessionMiddleware: RequestHandler,
  origins: readonly string[],
  tokenDeps: HandshakeTokenDeps
): void {
  io.use((socket, next) => {
    // @ts-expect-error socket.request.res is optional; express-session expects a Response-like object
    sessionMiddleware(socket.request, (socket.request.res ?? {}) as Parameters<typeof sessionMiddleware>[1], next)
  })
  // After the session middleware: it compares the handshake token with the session's
  io.use(createHandshakeTokenCheck(origins, tokenDeps))
}

export function configureSocketIO(
  server: HttpServer,
  sessionMiddleware: RequestHandler,
  config: { getCorsConfig: () => { origin: string[]; methods: string[]; credentials: boolean } },
  deps: SocketIODeps = {}
): SocketIOServer {
  const cors = config.getCorsConfig()
  const logger = deps.logger ?? createAppStructuredLogger()
  const io = new SocketIOServer(server, {
    serveClient: false,
    path: DEFAULTS.IO_PATH,
    pingTimeout: DEFAULTS.IO_PING_TIMEOUT_MS,
    pingInterval: DEFAULTS.IO_PING_INTERVAL_MS,
    cors,
    // cors covers polling responses only; every handshake's Origin is checked
    allowRequest: composeAllowRequest(createHandshakeOriginCheck(cors.origin, { logger }), deps.admission),
    ...bufferSizeOption(deps),
    ...wsEngineOption(deps),
  })
  attachConnectionGuards(io, deps)

  useSessionAndHandshakeCheck(io, sessionMiddleware, cors.origin, resolveTokenDeps(deps, logger))

  debug('IO configured')
  return io
}

/**
 * Configure a separate Socket.IO server for the telnet namespace.
 * Returns null when telnet is not enabled.
 */
export function configureTelnetNamespace(
  server: HttpServer,
  sessionMiddleware: RequestHandler,
  config: Config,
  deps: SocketIODeps = {}
): SocketIOServer | null {
  if (config.telnet?.enabled !== true) {
    return null
  }

  const origins = config.http.origins
  const logger = deps.logger ?? createAppStructuredLogger({ config })
  const baseOptions = {
    serveClient: false,
    path: TELNET_DEFAULTS.IO_PATH,
    pingTimeout: DEFAULTS.IO_PING_TIMEOUT_MS,
    pingInterval: DEFAULTS.IO_PING_INTERVAL_MS,
    allowRequest: composeAllowRequest(createHandshakeOriginCheck(origins, { logger }), deps.admission),
    ...bufferSizeOption(deps),
    ...wsEngineOption(deps),
  }

  const options = config.getCorsConfig === undefined
    ? baseOptions
    : { ...baseOptions, cors: config.getCorsConfig() }

  const telnetIo = new SocketIOServer(server, options)
  attachConnectionGuards(telnetIo, deps)

  const tokenDeps = resolveTokenDeps(
    {
      tokenSecret: deps.tokenSecret ?? config.session.secret,
      tokenMaxAgeMs: deps.tokenMaxAgeMs ?? config.session.sessionTimeout ?? DEFAULTS.SESSION_TIMEOUT_MS
    },
    logger
  )
  useSessionAndHandshakeCheck(telnetIo, sessionMiddleware, origins, tokenDeps)

  debug('Telnet IO configured on path %s', TELNET_DEFAULTS.IO_PATH)
  return telnetIo
}
