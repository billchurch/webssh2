import type {
  PromptInput,
  ConnectionErrorPayload,
  ConnectionErrorDebugInfo
} from '../../types/contracts/v1/socket.js'
import type { SftpStatusResponse } from '../../types/contracts/v1/sftp.js'
import {
  INVALID_CREDENTIALS_MESSAGE,
  ValidationError,
  type Credentials,
  type SshLogin
} from '../../validation/ssh-target.js'
import type { AuthenticateRequest } from '../../validation/socket/types.js'
import type { CredentialSource } from '../../middleware/auth-processor.js'
import { createConnectionId, type SessionId, type AuthMethodToken } from '../../types/branded.js'
import {
  budgetOwnerOf,
  releaseSession,
  releaseSessionSlot,
  releaseSocketConnection,
  closeConnection,
  type AdapterContext
} from './service-socket-shared.js'
import { admitLogin, type LoginAdmission } from '../socket-budget.js'
import { MEMORY_REFUSED_MESSAGE } from './socket-memory.js'
import { checkSessionSlot, refuseForSessionLimit, takeSessionSlot } from './session-slot.js'

import type { ServiceSocketPrompt } from './service-socket-prompt.js'
import type { KeyboardInteractiveContext, KeyboardInteractiveHandler, TelnetConnectionConfig } from '../../services/interfaces.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { validateAuthMessage } from '../../validation/socket-messages.js'
import { VALIDATION_MESSAGES } from '../../constants/validation.js'
import { PROMPT_INPUT_TYPES } from '../../constants/prompt.js'
import { TELNET_DEFAULTS } from '../../constants/core.js'
import { buildSSHConfig, type KeyboardInteractiveOptions } from './ssh-config.js'
import { emitSocketLog } from '../../logging/socket-logger.js'
import type { TelnetLoginOutcome } from '../../services/telnet/telnet-auth.js'
import {
  evaluateAuthMethodPolicy,
  hasUsableCredential,
  isAuthMethodAllowed
} from '../../auth/auth-method-policy.js'
import { analyzeAlgorithms } from '../../services/ssh/algorithm-analyzer.js'
import { classifySshError } from '../../services/ssh/classify-ssh-error.js'
import type { SSHConnectionError } from '../../services/ssh/connection-handlers.js'
import type { NegotiatedAlgorithmSet } from '../../services/ssh/algorithm-audit.js'
import { buildConnectionInfo } from '../../services/ssh/connection-info.js'
import { buildReplayCredential, isReplayOffered } from './replay-credential.js'
import type {
  SocketSessionData,
  SocketSessionRequest,
  SocketSessionWriteStage
} from './socket-session-write.js'
import { persistSocketAuthEvent } from '../../auth/auth-session-adapter.js'
import {
  SESSION_LOGIN_CLIENT_KEY,
  SESSION_LOGIN_VERIFIED_KEY
} from '../../middleware/session-store-policy.js'

// Session writes made on the socket go with an auth event (authSucceeded or
// authFailed) through the auth session adapter. They run twice per write (on
// the socket's copy, then on the copy reloaded from the store), so they must
// be idempotent.
// After a successful login, mark the session as established, so the
// session store keeps it in the pool that floods of unused sessions can't
// evict (see session-store-policy.ts). The client address goes with it: one
// client's logins only ever evict its own.
const markLoginEstablished = (client: string | null) => (session: SocketSessionData): void => {
  Reflect.set(session, SESSION_LOGIN_VERIFIED_KEY, true)
  if (client === null) {
    Reflect.deleteProperty(session, SESSION_LOGIN_CLIENT_KEY)
  } else {
    Reflect.set(session, SESSION_LOGIN_CLIENT_KEY, client)
  }
}

/** A connected SSH or telnet session; only SSH carries a negotiated set */
interface ConnectedTransport {
  readonly id: string
  readonly negotiated?: NegotiatedAlgorithmSet | undefined
}

/** The parts of a login that success logging and finalisation use */
interface ConnectedLogin {
  readonly username: string
  readonly host: string
  readonly port: number
  /** The password, kept only for replay on this login's connection */
  readonly password: string | undefined
  readonly source: CredentialSource
}

const toConnectedLogin = (login: SshLogin, source: CredentialSource): ConnectedLogin => ({
  username: login.credentials.username,
  host: login.target.host,
  port: login.target.port,
  password: login.credentials.password,
  source
})

export class ServiceSocketAuthentication {
  /** One login at a time on this socket */
  private loginInFlight = false
  /** The login being attempted, for its failure records */
  private attempt: SshLogin | null = null

  constructor(
    private readonly context: AdapterContext,
    private readonly promptAdapter: ServiceSocketPrompt
  ) {}

  checkInitialAuth(): void {
    const { authPipeline, socket, debug } = this.context

    debug(`Checking initial auth state for client ${socket.id}`)
    this.context.state.requestedKeyboardInteractive = false
    this.logWithheldSessionCredentials()

    if (authPipeline.isAuthenticated()) {
      const login = authPipeline.getCredentials()

      if (login !== null) {
        this.context.state.originalAuthMethod = authPipeline.getAuthMethod()
        debug(`Client already authenticated via ${this.context.state.originalAuthMethod}, auto-connecting`)

        // Read before handleAuthentication switches to the manual provider
        const source = authPipeline.getCredentialSource()
        this.handleAuthentication({ login }, source).catch((error: unknown) => {
          this.context.debug('Initial authentication failed:', error)
        })
      }

      return
    }

    if (authPipeline.requiresAuthRequest()) {
      // Keyboard-interactive is SSH-only
      if (this.context.protocol === 'ssh' && this.context.config.ssh.alwaysSendKeyboardInteractivePrompts === true) {
        this.requestKeyboardInteractiveAuth()
      } else {
        this.requestAuthentication()
      }

      return
    }

    this.requestAuthentication()
  }

  /**
   * Log that the auth pipeline refused to auto-connect with credentials an
   * HTTP route stored in the session (telnet never uses them). Logs the
   * source only, never the username, password or stored target.
   */
  private logWithheldSessionCredentials(): void {
    const source = this.context.authPipeline.getWithheldCredentialSource()
    if (source === null) {
      return
    }
    emitSocketLog(
      this.context,
      'warn',
      'policy_block',
      'Session credentials withheld from telnet; prompting for credentials',
      {
        status: 'failure',
        reason: 'session_credentials_withheld',
        data: { protocol: this.context.protocol, credentialSource: source }
      }
    )
  }

  requestAuthentication(): void {
    this.context.state.requestedKeyboardInteractive = false
    const method = this.context.authPipeline.getAuthMethod()
    this.context.debug(`Requesting authentication from client ${this.context.socket.id}, method: ${method}`)
    this.context.socket.emit(SOCKET_EVENTS.AUTHENTICATION, { action: 'request_auth' })
  }

  requestKeyboardInteractiveAuth(): void {
    if (!isAuthMethodAllowed(this.context.config.ssh.allowedAuthMethods, 'keyboard-interactive')) {
      this.context.debug('Keyboard-interactive auth request skipped due to disallowed method')
      this.requestAuthentication()
      return
    }

    this.context.state.requestedKeyboardInteractive = true
    this.context.debug(`Requesting keyboard-interactive auth from client ${this.context.socket.id}`)

    // Use the new prompt system for keyboard-interactive auth
    const inputs: PromptInput[] = [
      {
        id: 'username',
        label: 'Username:',
        type: PROMPT_INPUT_TYPES.TEXT,
        required: true
      },
      {
        id: 'password',
        label: 'Password:',
        type: PROMPT_INPUT_TYPES.PASSWORD,
        required: true
      }
    ]

    this.promptAdapter.sendInputPrompt(
      {
        title: 'SSH Authentication',
        message: 'Please provide your credentials',
        inputs,
        submitLabel: 'Connect',
        cancelLabel: 'Cancel',
        icon: 'Lock',
        severity: 'info'
      },
      async (response) => {
        if (response.action === 'cancel' || response.action === 'dismissed' || response.action === 'timeout') {
          this.emitAuthFailure('Authentication cancelled')
          return
        }

        const username = response.inputs?.['username']
        const password = response.inputs?.['password']

        if (username === undefined || password === undefined) {
          this.emitAuthFailure('Invalid authentication response')
          return
        }

        // Process as keyboard-interactive response
        await this.handleKeyboardInteractiveResponse([username, password])
      }
    )
  }

  /**
   * Handle SSH2 keyboard-interactive prompts from the server.
   * Converts SSH2 prompts to the unified prompt system.
   */
  handleSSHKeyboardInteractive(
    name: string,
    instructions: string,
    prompts: Array<{ prompt: string; echo: boolean }>,
    finishCallback: (responses: string[]) => void
  ): void {
    // Convert SSH2 prompts to our PromptInput format
    const inputs: PromptInput[] = prompts.map((p, index) => ({
      id: `prompt_${index}`,
      label: p.prompt,
      type: p.echo ? PROMPT_INPUT_TYPES.TEXT : PROMPT_INPUT_TYPES.PASSWORD,
      required: true
    }))

    const promptOptions = {
      title: name === '' ? 'Authentication Required' : name,
      inputs,
      submitLabel: 'Submit',
      cancelLabel: 'Cancel',
      icon: 'Key',
      severity: 'info' as const
    }

    // Only include message if instructions are non-empty
    const optionsWithMessage = instructions === ''
      ? promptOptions
      : { ...promptOptions, message: instructions }

    this.promptAdapter.sendInputPrompt(
      optionsWithMessage,
      (response) => {
        if (response.action === 'cancel' || response.action === 'dismissed' || response.action === 'timeout') {
          // Return empty responses to indicate cancellation
          finishCallback([])
          return
        }

        // Extract responses in the correct order
        const responses: string[] = []
        for (let i = 0; i < prompts.length; i++) {
          const key = `prompt_${i}`
          // Key is a controlled format (prompt_N) so this is safe
          // eslint-disable-next-line security/detect-object-injection
          responses.push(response.inputs?.[key] ?? '')
        }

        finishCallback(responses)
      }
    )
  }

  /**
   * Reply to an `authenticate` payload that failed to parse, on the same
   * channel as any other failed login so the client can prompt again.
   * An invalid target field is named ("Invalid host", "Invalid port");
   * anything else stays the generic "Invalid credentials".
   */
  rejectInvalidAuthenticate(error: Error): void {
    if (error instanceof ValidationError) {
      this.emitAuthFailure(error.message, { validation_error: error.detail })
      return
    }
    this.emitAuthFailure(INVALID_CREDENTIALS_MESSAGE, { validation_error: error.message })
  }

  async handleKeyboardInteractiveResponse(responses: string[]): Promise<void> {
    if (responses.length < 2 || responses[0] === undefined || responses[1] === undefined) {
      this.emitAuthFailure('Invalid authentication response')
      return
    }

    if (this.context.config.ssh.host === null) {
      this.emitAuthFailure('No SSH host configured')
      return
    }

    // Parse the same way as a normal authenticate payload
    const validation = validateAuthMessage(
      {
        username: responses[0],
        password: responses[1],
        host: this.context.config.ssh.host,
        port: this.context.config.ssh.port
      },
      this.context.config
    )
    if (!validation.ok) {
      this.rejectInvalidAuthenticate(validation.error)
      return
    }
    this.context.state.requestedKeyboardInteractive = true

    await this.handleAuthentication(validation.value, 'client')
  }

  /**
   * Log in with a parsed login: from the socket's `authenticate` payload,
   * keyboard-interactive responses, or the session an HTTP route stored.
   * `source` says where the credentials came from; replay keeps a password
   * only when the client supplied it.
   */
  async handleAuthentication(
    request: AuthenticateRequest,
    source: CredentialSource
  ): Promise<void> {
    if (this.context.services.memory?.isOverloaded() === true) {
      this.refuseLoginUnderMemoryPressure()
      return
    }
    const admission = admitLogin({
      loginInFlight: this.loginInFlight,
      hasConnection: this.context.state.connectionId !== null
    })
    if (!admission.ok) {
      this.refuseConcurrentLogin()
      return
    }
    // Checked now so a login that cannot get a slot does not connect; the
    // slot itself is taken only once the login succeeded
    const slot = checkSessionSlot(this.context)
    if (!slot.ok) {
      refuseForSessionLimit(this.context, slot.error)
      return
    }

    this.loginInFlight = true
    try {
      await this.runAuthentication(request, source, admission.value)
    } finally {
      this.loginInFlight = false
      // A login that left no connection holds no slot
      if (this.context.state.connectionId === null) {
        releaseSessionSlot(this.context.state)
      }
    }
  }

  private async runAuthentication(
    request: AuthenticateRequest,
    source: CredentialSource,
    admission: LoginAdmission
  ): Promise<void> {
    let issuedSessionId: SessionId | null = null
    try {
      const { login } = request
      this.attempt = login
      this.initializeAuthAttempt(login.credentials)
      this.logAuthAttempt(login)

      if (!this.prepareAuthCredentials(request)) {
        return
      }

      this.closeReplacedConnection(admission)

      const authResult = await this.performAuthentication(login)
      if (authResult === null) {
        return
      }
      issuedSessionId = authResult.sessionId

      // Branch connection based on protocol
      const connectionResult = this.context.protocol === 'telnet'
        ? await this.connectTelnet(login, authResult.sessionId)
        : await this.connectSSH(request, authResult.sessionId)

      this.adoptConnection(toConnectedLogin(login, source), authResult.sessionId, connectionResult)
    } catch (error) {
      this.releaseIssuedSession(issuedSessionId)
      this.handleAuthenticationError(error)
    } finally {
      this.attempt = null
    }
  }

  /**
   * Make a new connection the socket's own, unless it failed (free its
   * session) or the socket disconnected while it connected (close it).
   */
  private adoptConnection(
    login: ConnectedLogin,
    sessionId: SessionId,
    connected: ConnectedTransport | null
  ): void {
    if (connected === null) {
      releaseSession(this.context.services, sessionId)
      return
    }
    if (this.context.state.socketClosed) {
      this.discardLateConnection(connected.id, sessionId)
      return
    }
    // Others may have taken the last slots while this login connected
    const slot = takeSessionSlot(this.context)
    if (!slot.ok) {
      this.discardLateConnection(connected.id, sessionId)
      refuseForSessionLimit(this.context, slot.error)
      return
    }
    this.finalizeAuthentication(login, sessionId, connected)
  }

  /**
   * Tell the budgets who this SSH connection works for, so the exec, SFTP
   * and shell-backend holders the services open for it are weighed with
   * this client's other holders
   */
  private recordBudgetOwner(connectionId: string): void {
    if (this.context.protocol !== 'ssh') {
      return
    }
    try {
      const status = this.context.services.ssh.getConnectionStatus(createConnectionId(connectionId))
      if (status.ok && status.value !== null) {
        this.context.services.budgets.owners.set(status.value.client, budgetOwnerOf(this.context))
      }
    } catch (error) {
      this.context.debug('Budget owner not recorded:', error)
    }
  }

  /** One connection per socket: a new login ends the current one first */
  private closeReplacedConnection(admission: LoginAdmission): void {
    if (admission === 'replace') {
      this.context.debug('New login on this socket; closing the current connection')
      releaseSocketConnection(this.context)
    }
  }

  /**
   * A second login while one is still running is refused; the running one
   * carries on. Nothing is sent to the client, whose first login answers.
   */
  /** Memory is above the high-water mark: no new login is taken on */
  private refuseLoginUnderMemoryPressure(): void {
    this.context.services.memory?.noteRefused()
    emitSocketLog(this.context, 'warn', 'socket_limit', 'Login refused: memory limit reached', {
      status: 'failure',
      reason: 'Process memory above the high-water mark',
      data: { limit: 'memory' }
    })
    this.context.socket.emit(SOCKET_EVENTS.AUTHENTICATION, {
      action: 'auth_result',
      success: false,
      message: MEMORY_REFUSED_MESSAGE
    })
  }

  private refuseConcurrentLogin(): void {
    this.context.debug('Login refused: another login is in progress on this socket')
    emitSocketLog(this.context, 'warn', 'socket_limit', 'Login refused: another login is in progress', {
      status: 'failure',
      reason: 'Login already in progress',
      data: { limit: 'login_in_flight' }
    })
  }

  /**
   * The socket disconnected while this login was connecting: close the new
   * connection instead of adopting it.
   */
  private discardLateConnection(connectionId: string, sessionId: SessionId): void {
    this.context.debug('Socket closed during login; closing the new connection')
    closeConnection(this.context, connectionId)
    releaseSession(this.context.services, sessionId)
  }

  /**
   * Release a session issued by a failed attempt, unless the socket has
   * already adopted it as its current session.
   */
  private releaseIssuedSession(sessionId: SessionId | null): void {
    if (sessionId !== null && sessionId !== this.context.state.sessionId) {
      releaseSession(this.context.services, sessionId)
    }
  }

  private initializeAuthAttempt(credentials: Credentials): void {
    this.context.debug('Authenticating user:', credentials.username)
    if (!this.hasEstablishedLogin()) {
      this.context.state.username = credentials.username
    }
    this.context.state.originalAuthMethod ??= this.context.authPipeline.getAuthMethod()
  }

  /**
   * Hand the login to the auth pipeline, then check it carries a usable auth
   * method that the policy allows. The login is already parsed; nothing here
   * checks its shape again.
   */
  private prepareAuthCredentials(request: AuthenticateRequest): boolean {
    const { login } = request
    this.context.authPipeline.setManualCredentials(login)

    if (!hasUsableCredential(login.credentials)) {
      this.emitAuthFailure(INVALID_CREDENTIALS_MESSAGE)
      return false
    }

    // Auth method policy enforcement is SSH-only
    if (this.context.protocol === 'ssh' && !this.enforceAuthMethodPolicy(login.credentials)) {
      return false
    }

    this.storeTerminalSettings(request)

    // While a login is established, its identity stays in the socket's
    // records; an attempt names its own user and target in its records'
    // data, and replaces the identity only once it succeeds
    if (!this.hasEstablishedLogin()) {
      this.context.state.targetHost = login.target.host
      this.context.state.targetPort = login.target.port
      this.context.state.username = login.credentials.username
    }

    return true
  }

  /** A login on this socket has succeeded and its connection is open */
  private hasEstablishedLogin(): boolean {
    return this.context.state.connectionId !== null
  }

  private storeTerminalSettings(request: AuthenticateRequest): void {
    const { initialTermSettings } = this.context.state
    const { term } = request.login.target

    if (term !== '') {
      initialTermSettings.term = term
    }

    if (request.rows !== undefined) {
      initialTermSettings.rows = request.rows
    }

    if (request.cols !== undefined) {
      initialTermSettings.cols = request.cols
    }

    this.context.debug('Stored initial terminal settings:', initialTermSettings)
  }

  private async performAuthentication(
    login: SshLogin
  ): Promise<{ sessionId: SessionId } | null> {
    const authResult = await this.context.services.auth.authenticate(login)

    if (authResult.ok) {
      return authResult.value
    }

    this.emitAuthFailure(authResult.error.message)
    return null
  }

  /**
   * Keyboard-interactive handler that forwards prompts to the client.
   * This handler is called by the SSH service when the SSH server requests
   * keyboard-interactive authentication.
   *
   * Bound to `this` in constructor or method that uses it.
   */
  private readonly keyboardInteractiveHandler: KeyboardInteractiveHandler = (
    context: KeyboardInteractiveContext,
    respond: (responses: string[]) => void
  ) => {
    this.context.debug('Forwarding keyboard-interactive prompts to client:', {
      name: context.name,
      instructions: context.instructions,
      promptCount: context.prompts.length
    })

    // Use the existing method that converts SSH2 prompts to our prompt system
    this.handleSSHKeyboardInteractive(
      context.name,
      context.instructions,
      context.prompts,
      respond
    )
  }

  private async connectSSH(
    request: AuthenticateRequest,
    sessionId: SessionId
  ): Promise<ConnectedTransport | null> {
    const { target } = request.login
    // Create keyboard-interactive options with our handler
    const keyboardInteractiveOptions: KeyboardInteractiveOptions = {
      onKeyboardInteractive: this.keyboardInteractiveHandler
    }

    // Only set forwardAllPrompts if explicitly requested
    if (request.forwardAllKeyboardInteractivePrompts === true) {
      keyboardInteractiveOptions.forwardAllPrompts = true
    }

    const sshConfig = buildSSHConfig(
      request.login,
      sessionId,
      this.context.config,
      keyboardInteractiveOptions
    )

    // Pass the socket for host key verification communication
    sshConfig.socket = this.context.socket
    // Bounds this client's name lookups (app/ssh/bounded-resolver.ts)
    const { clientIp } = this.context.state
    if (clientIp !== null) {
      sshConfig.clientKey = clientIp
    }

    const sshResult = await this.context.services.ssh.connect(sshConfig)

    if (sshResult.ok) {
      return sshResult.value
    }

    // Emit connection-error event with structured error info (including algorithm debug data)
    this.emitConnectionError(
      sshResult.error,
      target.host,
      target.port
    )
    return null
  }

  private async connectTelnet(
    login: SshLogin,
    sessionId: SessionId
  ): Promise<{ id: string } | null> {
    const { target, credentials } = login
    const telnetService = this.context.services.telnet
    if (telnetService === undefined) {
      this.emitAuthFailure('Telnet is not enabled on this server')
      return null
    }

    const telnetConfig: TelnetConnectionConfig = {
      sessionId,
      host: target.host,
      port: target.port,
      username: credentials.username,
      timeout: this.context.config.telnet?.timeout ?? TELNET_DEFAULTS.TIMEOUT_MS,
      term: this.context.config.telnet?.term ?? TELNET_DEFAULTS.TERM,
      expectTimeout: this.context.config.telnet?.auth.expectTimeout ?? TELNET_DEFAULTS.EXPECT_TIMEOUT_MS,
    }

    if (credentials.password !== undefined) {
      telnetConfig.password = credentials.password
    }
    if (this.context.state.clientIp !== null) {
      telnetConfig.clientKey = this.context.state.clientIp
    }

    const loginPrompt = buildOptionalRegex(this.context.config.telnet?.auth.loginPrompt)
    if (loginPrompt !== undefined) {
      telnetConfig.loginPrompt = loginPrompt
    }

    const passwordPrompt = buildOptionalRegex(this.context.config.telnet?.auth.passwordPrompt)
    if (passwordPrompt !== undefined) {
      telnetConfig.passwordPrompt = passwordPrompt
    }

    const failurePattern = buildOptionalRegex(this.context.config.telnet?.auth.failurePattern)
    if (failurePattern !== undefined) {
      telnetConfig.failurePattern = failurePattern
    }

    // The TCP connection is not a login: auth_success or auth_failure is
    // logged only when the automated login is seen to end
    telnetConfig.onLoginResult = (outcome) => {
      this.logTelnetLoginResult(outcome, target.host, target.port)
    }

    const result = await telnetService.connect(telnetConfig)

    if (result.ok) {
      return result.value
    }

    this.emitAuthFailure(result.error.message)
    return null
  }

  private finalizeAuthentication(
    authCredentials: ConnectedLogin,
    sessionId: SessionId,
    connected: ConnectedTransport
  ): void {
    const connectionId = connected.id
    // A reauthentication replaces the socket's session; free the old one
    const previousSessionId = this.context.state.sessionId
    if (previousSessionId !== null && previousSessionId !== sessionId) {
      this.context.services.sftp?.cancelSessionTransfers(previousSessionId)
      releaseSession(this.context.services, previousSessionId)
    }

    this.context.state.connectionId = connectionId
    this.context.state.sessionId = sessionId
    this.context.state.username = authCredentials.username
    this.context.state.targetHost = authCredentials.host
    this.context.state.targetPort = authCredentials.port
    this.recordBudgetOwner(connectionId)
    // Replaces any earlier login's replay state: a password never outlives
    // the connection it was entered for
    this.context.state.replayCredential = buildReplayCredential({
      allowReplay: this.context.config.options.allowReplay,
      source: authCredentials.source,
      password: authCredentials.password,
      connectionId
    })

    // Clear authFailed and mark the session established on success. Always written:
    // the socket's copy may predate an authFailed another socket stored.
    const req = this.context.socket.request as SocketSessionRequest
    if (req.session !== undefined) {
      void persistSocketAuthEvent(
        req,
        { type: 'authSucceeded' },
        this.context.config,
        {
          onError: (stage, error) => {
            this.logSessionWriteError('clear_auth_failed', stage, error)
          }
        },
        markLoginEstablished(this.context.state.clientIp)
      )
    }

    if (this.context.protocol === 'telnet') {
      this.logTelnetConnected(authCredentials, connectionId)
    } else {
      this.logAuthSuccess(authCredentials, connectionId)
    }
    this.emitAuthSuccess(authCredentials)
    this.emitConnectionInfo(connected)

    const method = this.context.state.originalAuthMethod ?? 'manual'
    this.context.debug(`Authentication successful via ${method}, socket=${this.context.socket.id}`)
    this.context.state.requestedKeyboardInteractive = false
  }

  private emitAuthFailure(message: string, data?: Record<string, unknown>): void {
    this.context.socket.emit(SOCKET_EVENTS.AUTHENTICATION, {
      action: 'auth_result',
      success: false,
      message
    })

    this.logAuthFailure(message, data)
  }

  /**
   * Clear session credentials after authentication failure.
   * This ensures subsequent connection attempts prompt for fresh credentials
   * instead of auto-connecting with stale failing credentials.
   * Also sets authFailed flag to prevent middleware from repopulating
   * credentials from cached Basic Auth header.
   */
  private clearSessionCredentials(): void {
    const req = this.context.socket.request as SocketSessionRequest
    if (req.session !== undefined) {
      // Clears the stored login and records the failure, so the next HTTP
      // request does not refill it from a cached Basic Auth header
      void persistSocketAuthEvent(req, { type: 'authFailed' }, this.context.config, {
        onError: (stage, error) => {
          this.logSessionWriteError('mark_auth_failed', stage, error)
        }
      })
      this.context.debug('Cleared session credentials and set authFailed flag')
    }
  }

  /**
   * Log a failed socket-side session write. Logs the operation and the
   * store's error message only, never the session's contents.
   */
  private logSessionWriteError(
    operation: 'clear_auth_failed' | 'mark_auth_failed',
    stage: SocketSessionWriteStage,
    error: unknown
  ): void {
    const reason = error instanceof Error ? error.message : 'Session store error'
    if (stage === 'missing') {
      this.context.debug(`Session write ${operation} skipped: session not in store`)
      return
    }
    emitSocketLog(this.context, 'warn', 'error', 'Failed to persist session write', {
      status: 'failure',
      reason,
      data: { operation, stage }
    })
  }

  /**
   * Emit a connection-error event with structured error information.
   * This is used for rich error display in the client modal.
   */
  private emitConnectionError(
    error: Error | SSHConnectionError,
    host: string,
    port: number
  ): void {
    const { type: errorType, message: errorMessage, title } = classifySshError(error)

    // Clear session credentials for auth failures so re-auth prompts for new credentials
    if (errorType === 'auth') {
      this.clearSessionCredentials()
    }

    // Build debug info only for algorithm errors when algorithm data is available
    let debugInfo: ConnectionErrorDebugInfo | undefined
    const sshError = error as SSHConnectionError
    if (errorType === 'algorithm' && sshError.capturedAlgorithms !== undefined) {
      const { client, server } = sshError.capturedAlgorithms
      const analysis = analyzeAlgorithms(client, server)

      debugInfo = {
        clientAlgorithms: client,
        serverAlgorithms: server,
        analysis,
        errorDetails: errorMessage
      }

      this.context.debug('Emitting connection-error with algorithm debug info')
    }

    // Build payload without debugInfo first
    const basePayload = {
      errorType,
      title,
      message: errorMessage,
      host,
      port,
      canRetry: errorType === 'auth' || errorType === 'timeout'
    }

    // Only add debugInfo if it's defined (exactOptionalPropertyTypes compliance)
    const payload: ConnectionErrorPayload = debugInfo === undefined
      ? basePayload
      : { ...basePayload, debugInfo }

    this.context.socket.emit(SOCKET_EVENTS.CONNECTION_ERROR, payload)

    // Log with the appropriate event type based on error classification
    if (errorType === 'auth') {
      this.logAuthFailure(errorMessage, { host, port })
    } else {
      this.logConnectionFailure(errorMessage, errorType, { host, port })
    }
  }

  /**
   * Log a connection failure event for non-authentication errors.
   * Used for algorithm mismatches, network errors, timeouts, etc.
   */
  private logConnectionFailure(
    reason: string,
    errorType: ConnectionErrorPayload['errorType'],
    data?: Record<string, unknown>
  ): void {
    const combinedData = { reason, errorType, ...this.attemptLogData(), ...data }

    emitSocketLog(this.context, 'warn', 'connection_failure', 'Connection failed', {
      status: 'failure',
      reason,
      data: combinedData
    })
  }

  private enforceAuthMethodPolicy(credentials: Credentials): boolean {
    const policyResult = evaluateAuthMethodPolicy(
      this.context.config.ssh.allowedAuthMethods,
      {
        password: credentials.password,
        privateKey: credentials.privateKey,
        requestedKeyboardInteractive: this.context.state.requestedKeyboardInteractive
      }
    )

    if (policyResult.ok) {
      return true
    }

    this.emitAuthMethodViolation(policyResult.error.method)
    return false
  }

  private emitAuthMethodViolation(method: AuthMethodToken): void {
    const payload = {
      error: 'auth_method_disabled' as const,
      method
    }

    this.context.debug('Authentication blocked: method %s disabled by policy', method)
    this.context.state.requestedKeyboardInteractive = false
    this.context.socket.emit(SOCKET_EVENTS.SSH_AUTH_FAILURE, payload)
    this.emitAuthFailure(VALIDATION_MESSAGES.AUTH_METHOD_DISABLED, { method })
  }

  private handleAuthenticationError(error: unknown): void {
    const message = error instanceof Error ? error.message : VALIDATION_MESSAGES.AUTHENTICATION_FAILED
    this.emitAuthFailure(message)
    this.context.debug('Authentication error:', error)
  }

  private emitAuthSuccess(credentials: ConnectedLogin): void {
    const { socket, config } = this.context
    // Offer replay only when this connection has a password it may send
    const replayOffered = config.options.allowReplay &&
      isReplayOffered(this.context.state.replayCredential)

    // Logged in: pastes and uploads may use the server's full message size
    this.context.services.preLogin?.lift(socket.conn)

    socket.emit(SOCKET_EVENTS.AUTHENTICATION, {
      action: 'auth_result',
      success: true
    })

    if (this.context.protocol === 'telnet') {
      // Telnet: simplified permissions (no host key verification, no SFTP)
      socket.emit(SOCKET_EVENTS.PERMISSIONS, {
        autoLog: config.options.autoLog,
        allowReplay: replayOffered,
        allowReconnect: config.options.allowReconnect,
        allowReauth: config.options.allowReauth,
      })
    } else {
      const hostKeyVerificationConfig = config.ssh.hostKeyVerification
      socket.emit(SOCKET_EVENTS.PERMISSIONS, {
        autoLog: config.options.autoLog,
        allowReplay: replayOffered,
        allowReconnect: config.options.allowReconnect,
        allowReauth: config.options.allowReauth,
        hostKeyVerification: {
          enabled: hostKeyVerificationConfig.enabled,
          clientStoreEnabled: hostKeyVerificationConfig.clientStore.enabled,
          unknownKeyAction: hostKeyVerificationConfig.unknownKeyAction,
        },
      })

      // Emit SFTP status after successful SSH authentication
      this.emitSftpStatus()
    }

    socket.emit(SOCKET_EVENTS.GET_TERMINAL, true)

    const protocolScheme = this.context.protocol === 'telnet' ? 'telnet' : 'ssh'
    const connectionString = `${protocolScheme}://${credentials.host}:${credentials.port}`
    socket.emit(SOCKET_EVENTS.UPDATE_UI, { element: 'footer', value: connectionString })
    socket.emit(SOCKET_EVENTS.UPDATE_UI, { element: 'status', value: 'Connected' })
  }

  /**
   * Send the negotiated kex, host key and cipher after an SSH login, only
   * when options.connectionInfo is enabled (#679, ADR 0002).
   */
  private emitConnectionInfo(connected: ConnectedTransport): void {
    if (this.context.config.options.connectionInfo !== true) {
      return
    }
    if (this.context.protocol !== 'ssh' || connected.negotiated === undefined) {
      return
    }
    this.context.socket.emit(
      SOCKET_EVENTS.CONNECTION_INFO,
      buildConnectionInfo(connected.negotiated)
    )
  }

  /**
   * Emit SFTP status to client after authentication success.
   * Informs the client about SFTP feature availability and configuration limits.
   */
  private emitSftpStatus(): void {
    const { socket, config, debug: log } = this.context
    const sftpConfig = config.ssh.sftp

    // If SFTP is not configured or disabled, emit disabled status
    if (sftpConfig?.enabled !== true) {
      const statusResponse: SftpStatusResponse = { enabled: false }
      socket.emit(SOCKET_EVENTS.SFTP_STATUS, statusResponse)
      log('SFTP status emitted: disabled')
      return
    }

    // SFTP is enabled, emit configuration limits
    const hasPathRestrictions = sftpConfig.allowedPaths !== null && sftpConfig.allowedPaths.length > 0
    const statusResponse: SftpStatusResponse = {
      enabled: true,
      config: {
        maxFileSize: sftpConfig.maxFileSize,
        chunkSize: sftpConfig.chunkSize,
        maxConcurrentTransfers: sftpConfig.maxConcurrentTransfers,
        hasPathRestrictions,
        blockedExtensions: sftpConfig.blockedExtensions
      }
    }

    socket.emit(SOCKET_EVENTS.SFTP_STATUS, statusResponse)
    log('SFTP status emitted: enabled with config', statusResponse.config)
  }

  private logAuthAttempt(login: SshLogin): void {
    emitSocketLog(this.context, 'info', 'auth_attempt', 'Authentication attempt received', {
      data: this.buildAuthLogData(login)
    })
  }

  private logAuthSuccess(credentials: ConnectedLogin, connectionId: string): void {
    emitSocketLog(this.context, 'info', 'auth_success', 'Authentication succeeded', {
      status: 'success',
      data: {
        host: credentials.host,
        port: credentials.port,
        connection_id: connectionId
      }
    })
  }

  /** A telnet TCP connection is open; the login, if any, happens in the stream */
  private logTelnetConnected(credentials: ConnectedLogin, connectionId: string): void {
    emitSocketLog(this.context, 'info', 'session_start', 'Telnet connection established', {
      status: 'success',
      data: {
        host: credentials.host,
        port: credentials.port,
        connection_id: connectionId
      }
    })
  }

  private logTelnetLoginResult(outcome: TelnetLoginOutcome, host: string, port: number): void {
    if (outcome === 'authenticated') {
      emitSocketLog(this.context, 'info', 'auth_success', 'Authentication succeeded', {
        status: 'success',
        data: { host, port }
      })
      return
    }
    this.logAuthFailure('Telnet login failed', { host, port })
  }

  private logAuthFailure(reason: string, data?: Record<string, unknown>): void {
    const combinedData = { reason, ...this.attemptLogData(), ...data }

    emitSocketLog(this.context, 'warn', 'auth_failure', 'Authentication failed', {
      status: 'failure',
      reason,
      data: combinedData
    })
  }

  /**
   * The user and target of the login in progress. While another login is
   * established its identity stays in the record's context, so a failed
   * attempt names its own user and target here.
   */
  private attemptLogData(): Record<string, unknown> {
    if (this.attempt === null) {
      return {}
    }
    return {
      requested_username: this.attempt.credentials.username,
      host: this.attempt.target.host,
      port: this.attempt.target.port
    }
  }

  private buildAuthLogData(login: SshLogin): Record<string, unknown> {
    const { target, credentials } = login
    return {
      host: target.host,
      port: target.port,
      requested_username: credentials.username,
      password_present: credentials.password !== undefined,
      private_key_present: credentials.privateKey !== undefined,
      passphrase_present: credentials.passphrase !== undefined
    }
  }
}

/**
 * Convert a config string pattern to a RegExp, returning undefined
 * for empty or missing patterns. Catches invalid regex syntax to
 * prevent crashes from misconfigured patterns.
 */
function buildOptionalRegex(pattern: string | undefined): RegExp | undefined {
  if (pattern === undefined || pattern === '') {
    return undefined
  }
  try {
    return new RegExp(pattern)
  } catch {
    return undefined
  }
}
