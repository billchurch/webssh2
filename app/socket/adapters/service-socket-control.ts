import { releaseSessionSlot, releaseSocketConnection, type AdapterContext } from './service-socket-shared.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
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

    // Logins still in flight see this and close what they open
    this.context.state.socketClosed = true
    releaseSocketConnection(this.context)
    releaseSessionSlot(this.context.state)
    this.context.state.outputBudget?.release()
    this.context.state.outputBudget = null

    this.context.state.replayCredential = null
    this.context.state.shellConnectionId = null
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
        this.writeReplay(decision.password)
        return
      default: {
        const unhandled: never = decision
        this.context.debug('Unknown replay decision:', unhandled)
      }
    }
  }

  private writeReplay(password: string): void {
    const lineEnding = this.context.config.options.replayCRLF === true ? '\r\n' : '\n'
    const input = this.context.state.shellInput
    if (input === null) {
      this.rejectReplay(
        'warn',
        'No active shell for credential replay',
        'Credential replay failed: no active shell',
        'No active shell'
      )
      return
    }

    // Replays go through the same input flow and cap as typed input
    const pushed = input.push(`${password}${lineEnding}`)
    if (!pushed.ok) {
      this.rejectReplay(
        'warn',
        'Credential replay dropped: the remote end is not reading input',
        'Credential replay failed: input queue full',
        'Remote end is not reading input'
      )
      return
    }
    this.context.debug(`Credential replay completed, socket=${this.context.socket.id} crlf=${this.context.config.options.replayCRLF === true ? '1' : '0'}`)
    this.logCredentialReplay('info', 'success', 'Credential replay completed', {
      allowReplay: true
    })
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
