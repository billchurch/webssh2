import type { Client, NegotiatedAlgorithms } from 'ssh2'
import type { SSHConfig, SSHConnection } from '../interfaces.js'
import type { ConnectionPool } from './connection-pool.js'
import type { SessionStore } from '../../state/store.js'
import type { LogStatus } from '../../logging/log-context.js'
import type { ConnectionLogger } from './connection-logger.js'
import type { AlgorithmCapture, CapturedAlgorithms } from './algorithm-capture.js'
import { normalizeSSHErrorMessage } from './error-normalizer.js'
import type { AlgorithmAuditConfig } from '../../types/config.js'
import { auditNegotiatedAlgorithms, normalizeNegotiated } from './algorithm-audit.js'

type DebugLogger = (message?: unknown, ...params: unknown[]) => void

/**
 * Extended error type that includes captured algorithm information
 */
export interface SSHConnectionError extends Error {
  capturedAlgorithms?: CapturedAlgorithms
}

export interface ConnectionHandlerDependencies {
  readonly pool: ConnectionPool
  readonly store: SessionStore
  readonly connectionLogger: ConnectionLogger
  readonly debug: DebugLogger
  readonly algorithmCapture?: AlgorithmCapture | null
  /** ssh.algorithmAudit; the handshake event is logged only when enabled */
  readonly algorithmAudit?: AlgorithmAuditConfig | undefined
  /** options.connectionInfo; the handshake is kept on the connection only when set */
  readonly captureNegotiated?: boolean
}

export interface RegisterConnectionHandlersInput {
  readonly client: Client
  readonly connection: SSHConnection
  readonly config: SSHConfig
  /**
   * Returns true once the connect promise has settled (timeout, error or
   * ready). A late 'ready' after settlement must not pool the abandoned
   * connection or dispatch CONNECTION_ESTABLISHED (issue #536).
   */
  readonly isSettled: () => boolean
  readonly onReady: () => void
  readonly onError: (error: Error) => void
}

export function registerConnectionHandlers(
  deps: ConnectionHandlerDependencies,
  input: RegisterConnectionHandlersInput
): void {
  input.client.on('ready', createReadyHandler(deps, input))
  input.client.on('error', createErrorHandler(deps, input))
  input.client.on('close', createCloseHandler(deps, input))
  if (deps.algorithmAudit?.enabled === true) {
    // The initial handshake only: a rekey renegotiates from the same lists
    input.client.once('handshake', createHandshakeHandler(deps, input, deps.algorithmAudit))
  }
  if (deps.captureNegotiated === true) {
    input.client.once('handshake', createNegotiatedCapture(deps, input))
  }
}

function createNegotiatedCapture(
  deps: ConnectionHandlerDependencies,
  input: RegisterConnectionHandlersInput
): (negotiated: NegotiatedAlgorithms) => void {
  return (negotiated) => {
    const normalized = normalizeNegotiated(negotiated)
    if (normalized.ok) {
      input.connection.negotiated = normalized.value
    } else {
      deps.debug('Negotiated algorithms not kept:', normalized.error)
    }
  }
}

function createHandshakeHandler(
  deps: ConnectionHandlerDependencies,
  input: RegisterConnectionHandlersInput,
  audit: AlgorithmAuditConfig
): (negotiated: NegotiatedAlgorithms) => void {
  return (negotiated) => {
    const outcome = auditNegotiatedAlgorithms(negotiated, audit.profile)
    if (!outcome.ok) {
      deps.debug('Negotiated algorithms not logged:', outcome.error)
      return
    }
    const { level, message, data } = outcome.value
    deps.connectionLogger.log(
      deps.connectionLogger.baseFromConnection(input.connection),
      level,
      'ssh_algorithms_negotiated',
      message,
      {
        connectionId: input.connection.id,
        status: 'success',
        ...(level === 'warn' ? { reason: 'algorithms_out_of_profile' } : {}),
        data
      }
    )
  }
}

function createReadyHandler(
  deps: ConnectionHandlerDependencies,
  input: RegisterConnectionHandlersInput
): () => void {
  return () => {
    if (input.isSettled()) {
      // The connect promise already settled (e.g. service timeout fired and
      // client.end() was called); ignore the late ready event so the
      // abandoned connection is never pooled. The close handler completes
      // the cleanup.
      deps.debug('SSH ready event after connect already settled - ignoring')
      return
    }
    deps.debug('SSH connection ready')

    input.connection.status = 'connected'
    input.connection.lastActivity = Date.now()
    deps.pool.add(input.connection)

    deps.store.dispatch(input.config.sessionId, {
      type: 'CONNECTION_ESTABLISHED',
      payload: { connectionId: input.connection.id }
    })

    deps.connectionLogger.log(
      deps.connectionLogger.baseFromConnection(input.connection),
      'info',
      'session_start',
      'SSH connection established',
      {
        connectionId: input.connection.id,
        status: 'success',
        durationMs: Date.now() - input.connection.createdAt
      }
    )

    input.onReady()
  }
}

function createErrorHandler(
  deps: ConnectionHandlerDependencies,
  input: RegisterConnectionHandlersInput
): (error: Error & { level?: string }) => void {
  // Deliberately NOT gated on isSettled(): error/close listeners live for the
  // connection's whole lifetime, so post-ready runtime failures must keep
  // dispatching CONNECTION_ERROR. After a connect timeout, client.end() makes
  // ssh2 emit 'error', dispatching CONNECTION_ERROR post-settle — harmless,
  // as the connect promise is settle-guarded and no CONNECTION_ESTABLISHED
  // preceded it.
  return (error) => {
    const errorMessage = normalizeSSHErrorMessage(error)
    deps.debug('SSH connection error:', errorMessage)
    deps.debug('SSH error details:', {
      message: errorMessage,
      level: error.level,
      stack: error.stack
    })

    input.connection.status = 'error'

    deps.store.dispatch(input.config.sessionId, {
      type: 'CONNECTION_ERROR',
      payload: { error: errorMessage }
    })

    deps.connectionLogger.log(
      deps.connectionLogger.baseFromConnection(input.connection),
      'error',
      'error',
      'SSH connection error',
      {
        connectionId: input.connection.id,
        status: 'failure',
        reason: errorMessage,
        errorCode: error.level
      }
    )

    // Attach captured algorithms to the error for debug error pages
    const extendedError: SSHConnectionError = error
    if (deps.algorithmCapture?.hasData() === true) {
      extendedError.capturedAlgorithms = deps.algorithmCapture.getAlgorithms()
      deps.debug('Attached captured algorithms to error:', extendedError.capturedAlgorithms)
    }

    input.onError(extendedError)
  }
}

function createCloseHandler(
  deps: ConnectionHandlerDependencies,
  input: RegisterConnectionHandlersInput
): () => void {
  return () => {
    deps.debug('SSH connection closed')
    deps.pool.remove(input.connection.id)

    deps.store.dispatch(input.config.sessionId, {
      type: 'CONNECTION_CLOSED',
      payload: {}
    })

    const status: LogStatus = input.connection.status === 'error' ? 'failure' : 'success'
    deps.connectionLogger.log(
      deps.connectionLogger.baseFromConnection(input.connection),
      'info',
      'session_end',
      'SSH connection closed',
      {
        connectionId: input.connection.id,
        status,
        durationMs: Date.now() - input.connection.createdAt
      }
    )
  }
}
