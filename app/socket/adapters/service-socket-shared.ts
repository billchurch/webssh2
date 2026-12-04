import type { Socket } from 'socket.io'
import type { Duplex } from 'node:stream'
import type { Services, ProtocolType } from '../../services/interfaces.js'
import type { Config } from '../../types/config.js'
import type { SessionId } from '../../types/branded.js'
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

export interface SSH2Stream extends Duplex {
  setWindow?(rows: number, cols: number): void
}

export interface AdapterSharedState {
  sessionId: SessionId | null
  connectionId: string | null
  shellStream: SSH2Stream | null
  /** The connection the shell stream was opened on */
  shellConnectionId: string | null
  /** What credential replay may send; bound to one connection */
  replayCredential: ReplayCredential | null
  originalAuthMethod: AuthMethod | null
  initialTermSettings: { term?: string; rows?: number; cols?: number }
  clientIp: string | null
  clientPort: number | null
  clientSourcePort: number | null
  targetHost: string | null
  targetPort: number | null
  username: string | null
  userAgent: string | null
  requestedKeyboardInteractive: boolean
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
    replayCredential: null,
    originalAuthMethod: null,
    initialTermSettings: {},
    clientIp: null,
    clientPort: null,
    clientSourcePort: null,
    targetHost: null,
    targetPort: null,
    username: null,
    userAgent: null,
    requestedKeyboardInteractive: false
  }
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
