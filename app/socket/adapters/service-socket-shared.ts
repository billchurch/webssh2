import type { Socket } from 'socket.io'
import type { Duplex } from 'node:stream'
import type { Services, ProtocolType } from '../../services/interfaces.js'
import type { Config } from '../../types/config.js'
import { createConnectionId, type SessionId } from '../../types/branded.js'
import type { UnifiedAuthPipeline } from '../../auth/auth-pipeline.js'
import type { AuthMethod } from '../../auth/providers/auth-provider.interface.js'
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
} from '../../types/contracts/v1/socket.js'
import type { StructuredLogger } from '../../logging/structured-logger.js'
import type { ReplayCredential } from './replay-credential.js'
import { clientKeyFor } from '../../utils/client-key.js'
import type { TerminalInputController } from './terminal-input.js'
import type { SocketOutputBudget } from './socket-output-budget.js'

export interface SSH2Stream extends Duplex {
  setWindow?(rows: number, cols: number): void
}

export interface AdapterSharedState {
  sessionId: SessionId | null
  connectionId: string | null
  shellStream: SSH2Stream | null
  /** The connection the shell stream was opened on */
  shellConnectionId: string | null
  /** Input flow towards the shell stream; every write to the shell goes through it */
  shellInput: TerminalInputController | null
  /** This socket's place in the process-wide queued-output budget */
  outputBudget: SocketOutputBudget | null
  /** What credential replay may send; bound to one connection */
  replayCredential: ReplayCredential | null
  originalAuthMethod: AuthMethod | null
  /**
   * The page declined the session's stored login, so this socket's logins
   * take none of the session's env vars either (#721)
   */
  storedLoginDeclined: boolean
  initialTermSettings: { term?: string; rows?: number; cols?: number }
  clientIp: string | null
  clientPort: number | null
  clientSourcePort: number | null
  targetHost: string | null
  targetPort: number | null
  username: string | null
  userAgent: string | null
  requestedKeyboardInteractive: boolean
  /** Set once the socket has disconnected; late work must not adopt state */
  socketClosed: boolean
  /** Gives back the socket's session slot, held from its login until it closes */
  sessionSlot: (() => void) | null
}

export interface AdapterContext {
  socket: Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>
  config: Config
  services: Services
  authPipeline: UnifiedAuthPipeline
  state: AdapterSharedState
  protocol: ProtocolType
  debug: (...args: unknown[]) => void
  logger: StructuredLogger
}

export function createAdapterSharedState(): AdapterSharedState {
  return {
    sessionId: null,
    connectionId: null,
    shellStream: null,
    shellConnectionId: null,
    shellInput: null,
    outputBudget: null,
    replayCredential: null,
    originalAuthMethod: null,
    storedLoginDeclined: false,
    initialTermSettings: {},
    clientIp: null,
    clientPort: null,
    clientSourcePort: null,
    targetHost: null,
    targetPort: null,
    username: null,
    userAgent: null,
    requestedKeyboardInteractive: false,
    socketClosed: false,
    sessionSlot: null
  }
}

/** Give back the socket's session slot, when it holds one */
export function releaseSessionSlot(state: AdapterSharedState): void {
  const release = state.sessionSlot
  state.sessionSlot = null
  release?.()
}

/**
 * Free the server-side state held for a session id: terminal entry,
 * auth cache entry and store state. Each login issues its own id, so an
 * id that is no longer the socket's current one must be released here.
 */
export function releaseSession(services: Services, sessionId: SessionId): void {
  services.terminal.destroy(sessionId)
  void services.auth.revokeSession(sessionId)
  services.session.delete(sessionId)
}

/**
 * Close one SSH or telnet connection (and its SFTP session). A failed
 * teardown is logged, never left unhandled.
 */
export function closeConnection(context: AdapterContext, connectionId: string): void {
  const { services } = context
  const connId = createConnectionId(connectionId)
  services.sftp?.closeSession(connId)
  const pending = context.protocol === 'telnet' && services.telnet !== undefined
    ? services.telnet.disconnect(connId)
    : services.ssh.disconnect(connId)
  pending.catch((error: unknown) => {
    context.debug('Connection teardown failed:', error)
  })
}

/**
 * Close the socket's current connection and free its session, leaving the
 * socket open. The shell stream is detached first, so its close is not
 * taken for the end of the socket's session. Used when a socket
 * disconnects and when a new login replaces the current connection.
 */
export function releaseSocketConnection(context: AdapterContext): void {
  const { state, services } = context
  state.shellStream = null
  state.shellConnectionId = null
  state.shellInput?.destroy()
  state.shellInput = null
  // A password never outlives the connection it was entered for
  state.replayCredential = null

  if (state.connectionId !== null) {
    closeConnection(context, state.connectionId)
  }

  if (state.sessionId !== null) {
    services.sftp?.cancelSessionTransfers(state.sessionId)
    releaseSession(services, state.sessionId)
  }

  state.connectionId = null
  state.sessionId = null
}

/**
 * Who this socket's work is accounted to in the process-wide budgets: its
 * client address (an IPv6 /64), or the socket itself when it has none
 */
export function budgetOwnerOf(context: AdapterContext): string {
  const address = context.state.clientIp
  return address === null ? `socket:${context.socket.id}` : clientKeyFor(address)
}

/**
 * Disconnect a socket and drop what is queued for it. A plain disconnect
 * lets Engine.IO wait until queued packets drain (or the ping times out),
 * so a client that stopped fetching would keep its queue after it was let
 * go; closing the connection with discard frees it at once.
 */
export function dropSocket(context: AdapterContext): void {
  context.socket.disconnect()
  const conn: unknown = Reflect.get(context.socket, 'conn')
  if (typeof conn !== 'object' || conn === null) {
    return
  }
  const close: unknown = Reflect.get(conn, 'close')
  if (typeof close === 'function') {
    try {
      Reflect.apply(close, conn, [true])
    } catch (error) {
      context.debug('Closing the connection failed:', error)
    }
  }
}
