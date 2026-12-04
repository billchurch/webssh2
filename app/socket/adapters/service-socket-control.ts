import { releaseSession, type AdapterContext, type SSH2Stream } from './service-socket-shared.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { createConnectionId } from '../../types/branded.js'
import { emitSocketLog } from '../../logging/socket-logger.js'
import type { LogLevel } from '../../logging/levels.js'
import type { LogStatus } from '../../logging/log-context.js'
import type { ControlAction } from '../../validation/socket-messages.js'
import { resolveReplay } from './replay-credential.js'

export class ServiceSocketControl {
  constructor(private readonly context: AdapterContext) {}

  handleControl(message: ControlAction): void {
    switch (message) {
      case 'replayCredentials':
        this.handleReplayCredentials()
        break
      case 'reauth':
        this.handleReauth()
        break
      default: {
        const unhandled: never = message
        this.context.debug('Unknown control message:', unhandled)
        break
      }
    }
  }

  handleDisconnect(): void {
    this.context.debug('Client disconnected')

    if (this.context.state.connectionId !== null) {
      const connId = createConnectionId(this.context.state.connectionId)
      const pending = this.context.protocol === 'telnet' && this.context.services.telnet !== undefined
        ? this.context.services.telnet.disconnect(connId)
        : this.context.services.ssh.disconnect(connId)
      // The socket is already gone; a failed teardown is logged, never left unhandled
      pending.catch((error: unknown) => {
        this.context.debug('Connection teardown failed:', error)
      })
    }

    if (this.context.state.sessionId !== null) {
      releaseSession(this.context.services, this.context.state.sessionId)
    }

    this.context.state.replayCredential = null
    this.context.state.shellStream = null
    this.context.state.shellConnectionId = null
    this.context.state.connectionId = null
    this.context.state.sessionId = null
    this.context.state.targetHost = null
    this.context.state.targetPort = null
    this.context.state.username = null
  }

  private handleReplayCredentials(): void {
    if (!this.context.config.options.allowReplay) {
      this.rejectReplay(
        'warn',
        'Credential replay not permitted by configuration',
        'Credential replay denied by configuration',
        'Credential replay not permitted',
        { allowReplay: false }
      )
      return
    }

    const decision = resolveReplay(this.context.state)
    switch (decision.kind) {
      case 'no-password':
        this.rejectReplay(
          'warn',
          'No stored password for credential replay',
          'Credential replay failed: no stored password',
          'No stored password available'
        )
        return
      case 'refuse-server-credentials':
        this.refuseServerCredentialReplay()
        return
      case 'no-shell':
        this.rejectReplay(
          'warn',
          'No active shell for credential replay',
          'Credential replay failed: no active shell',
          'No active shell'
        )
        return
      case 'send':
        this.writeReplay(decision.stream, decision.password)
        return
      default: {
        const unhandled: never = decision
        this.context.debug('Unknown replay decision:', unhandled)
      }
    }
  }

  private writeReplay(stream: SSH2Stream, password: string): void {
    const lineEnding = this.context.config.options.replayCRLF === true ? '\r\n' : '\n'
    const passwordToSend = `${password}${lineEnding}`

    try {
      stream.write(passwordToSend)
      this.context.debug(`Credential replay completed, socket=${this.context.socket.id} crlf=${this.context.config.options.replayCRLF === true ? '1' : '0'}`)
      this.logCredentialReplay('info', 'success', 'Credential replay completed', {
        allowReplay: true
      })
    } catch (error) {
      this.context.debug('Failed to replay credentials:', error)
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, 'Failed to replay credentials')
      const reason = error instanceof Error ? error.message : 'Unknown error'
      this.logCredentialReplay(
        'error',
        'failure',
        'Credential replay failed to write',
        undefined,
        reason
      )
    }
  }

  /**
   * Replay never types server-configured credentials (user.*, including
   * SSO-filled ones) into the shell: the client never had that password.
   * The log names the reason only, never a credential.
   */
  private refuseServerCredentialReplay(): void {
    const reason = 'Credential replay not available for server-provided credentials'
    this.context.debug('Credential replay refused: credentials came from the server configuration')
    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, reason)
    emitSocketLog(this.context, 'warn', 'credential_replay_refused', 'Credential replay refused', {
      status: 'failure',
      subsystem: 'shell',
      reason,
      data: { credential_source: 'config' }
    })
  }

  private handleReauth(): void {
    if (this.context.config.options.allowReauth) {
      this.context.debug('Requesting re-authentication')
      this.context.socket.emit(SOCKET_EVENTS.AUTHENTICATION, { action: 'reauth' })
    } else {
      this.context.debug('Re-authentication not permitted')
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, 'Re-authentication not permitted')
    }
  }

  private logCredentialReplay(
    level: LogLevel,
    status: LogStatus,
    message: string,
    data: Record<string, unknown> = {},
    reason?: string
  ): void {
    emitSocketLog(this.context, level, 'credential_replay', message, {
      status,
      subsystem: 'shell',
      ...(reason === undefined ? {} : { reason }),
      data
    })
  }

  private rejectReplay(
    level: LogLevel,
    debugMessage: string,
    logMessage: string,
    reason: string,
    data?: Record<string, unknown>
  ): void {
    this.context.debug(debugMessage)
    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, reason)
    this.logCredentialReplay(level, 'failure', logMessage, data, reason)
  }
}
