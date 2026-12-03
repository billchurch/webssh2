import type {
  AuthCredentials,
  PromptInput,
  ConnectionErrorPayload,
  ConnectionErrorDebugInfo
} from '../../types/contracts/v1/socket.js'
import type { SftpStatusResponse } from '../../types/contracts/v1/sftp.js'
import type { Credentials } from '../../validation/credentials.js'
import type { SessionId, AuthMethodToken } from '../../types/branded.js'
import { releaseSession, type AdapterContext } from './service-socket-shared.js'
import type { ServiceSocketPrompt } from './service-socket-prompt.js'
import type { KeyboardInteractiveContext, KeyboardInteractiveHandler, TelnetConnectionConfig } from '../../services/interfaces.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { validateAuthMessage } from '../../validation/socket-messages.js'
import { VALIDATION_MESSAGES } from '../../constants/validation.js'
import { PROMPT_INPUT_TYPES } from '../../constants/prompt.js'
import { TELNET_DEFAULTS } from '../../constants/core.js'
import { buildSSHConfig, type KeyboardInteractiveOptions } from './ssh-config.js'
import { emitSocketLog } from '../../logging/socket-logger.js'
import { evaluateAuthMethodPolicy, isAuthMethodAllowed } from '../../auth/auth-method-policy.js'
import { analyzeAlgorithms } from '../../services/ssh/algorithm-analyzer.js'
import { normalizeSSHErrorMessage } from '../../services/ssh/error-normalizer.js'
import type { SSHConnectionError } from '../../services/ssh/connection-handlers.js'
import {
  writeSocketSession,
  type SocketSessionData,
  type SocketSessionRequest,
  type SocketSessionWriteStage
} from './socket-session-write.js'

// Session writes made on the socket. They run twice per write (on the
// socket's copy, then on the copy reloaded from the store), so they must be
// idempotent.
const clearAuthFailed = (session: SocketSessionData): void => {
  Reflect.deleteProperty(session, 'authFailed')
}

// Clear the credentials and set authFailed so the next HTTP request does
// not repopulate them from a cached Basic Auth header.
const markAuthFailed = (session: SocketSessionData): void => {
  session['sshCredentials'] = undefined
  session['usedBasicAuth'] = false
  session['authFailed'] = true
}

export class ServiceSocketAuthentication {
  constructor(
    private readonly context: AdapterContext,
    private readonly promptAdapter: ServiceSocketPrompt
  ) {}

  checkInitialAuth(): void {
    const { authPipeline, socket, debug } = this.context

    debug(`Checking initial auth state for client ${socket.id}`)
    this.context.state.requestedKeyboardInteractive = false

    if (authPipeline.isAuthenticated()) {
      const creds = authPipeline.getCredentials()

      if (creds !== null) {
        this.context.state.originalAuthMethod = authPipeline.getAuthMethod()
        debug(`Client already authenticated via ${this.context.state.originalAuthMethod}, auto-connecting`)

        this.handleAuthentication(creds as AuthCredentials).catch((error: unknown) => {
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

  requestAuthentication(): void {
    this.context.state.requestedKeyboardInteractive = false
    const method = this.context.authPipeline.getAuthMethod()
    this.context.debug(`Requesting authentication from client ${this.context.socket.id}, method: ${method ?? 'manual'}`)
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
   * Reply to an `authenticate` payload that failed boundary validation, on the
   * same channel as any other failed login so the client can prompt again.
   */
  rejectInvalidCredentials(reason: string): void {
    this.emitAuthFailure('Invalid credentials', { validation_error: reason })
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

    // Apply the same field bounds as a normal authenticate payload
    const validation = validateAuthMessage({
      username: responses[0],
      password: responses[1],
      host: this.context.config.ssh.host,
      port: this.context.config.ssh.port
    })
    if (!validation.ok) {
      this.rejectInvalidCredentials(validation.error.message)
      return
    }
    this.context.state.requestedKeyboardInteractive = true

    await this.handleAuthentication(validation.value)
  }

  async handleAuthentication(credentials: AuthCredentials): Promise<void> {
    let issuedSessionId: SessionId | null = null
    try {
      this.initializeAuthAttempt(credentials)
      this.logAuthAttempt(credentials)

      const authCredentials = this.prepareAuthCredentials(credentials)
      if (authCredentials === null) {
        return
      }

      const authResult = await this.performAuthentication(authCredentials)
      if (authResult === null) {
        return
      }
      issuedSessionId = authResult.sessionId

      // Branch connection based on protocol
      const connectionResult = this.context.protocol === 'telnet'
        ? await this.connectTelnet(authCredentials, authResult.sessionId)
        : await this.connectSSH(authCredentials, authResult.sessionId)

      if (connectionResult === null) {
        releaseSession(this.context.services, authResult.sessionId)
        return
      }

      this.finalizeAuthentication(authCredentials, authResult.sessionId, connectionResult.id)
    } catch (error) {
      this.releaseIssuedSession(issuedSessionId)
      this.handleAuthenticationError(error)
    }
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

  private initializeAuthAttempt(credentials: AuthCredentials): void {
    this.context.debug('Authenticating user:', credentials.username)
    this.context.state.username = credentials.username
    this.context.state.originalAuthMethod ??= this.context.authPipeline.getAuthMethod()
  }

  private prepareAuthCredentials(credentials: AuthCredentials): AuthCredentials | null {
    if (!this.updateAuthPipeline(credentials)) {
      return null
    }

    const validatedCreds = this.context.authPipeline.getCredentials()

    if (!this.validateCredentials(validatedCreds)) {
      return null
    }

    // Auth method policy enforcement is SSH-only
    if (this.context.protocol === 'ssh' && !this.enforceAuthMethodPolicy(validatedCreds)) {
      return null
    }

    this.storeTerminalSettings(credentials)
    this.storePasswordIfEnabled(validatedCreds)

    return this.buildAuthCredentials(validatedCreds, credentials)
  }

  private updateAuthPipeline(credentials: AuthCredentials): boolean {
    if (Object.keys(credentials).length === 0) {
      return true
    }

    const pipelineCredentials: Record<string, unknown> = {
      username: credentials.username,
      host: credentials.host,
      port: credentials.port
    }

    if (credentials.password !== undefined) {
      pipelineCredentials['password'] = credentials.password
    }

    if (credentials.privateKey !== undefined) {
      pipelineCredentials['privateKey'] = credentials.privateKey
    }

    if (credentials.passphrase !== undefined) {
      pipelineCredentials['passphrase'] = credentials.passphrase
    }

    if (!this.context.authPipeline.setManualCredentials(pipelineCredentials)) {
      this.emitAuthFailure('Invalid credentials')
      return false
    }

    return true
  }

  private validateCredentials(validatedCreds: Credentials | null): validatedCreds is Credentials {
    if (validatedCreds === null) {
      this.emitAuthFailure('No credentials available')
      return false
    }

    return true
  }

  private storeTerminalSettings(credentials: AuthCredentials): void {
    const { initialTermSettings } = this.context.state

    if (credentials.term !== undefined) {
      initialTermSettings.term = credentials.term
    }

    if (credentials.rows !== undefined) {
      initialTermSettings.rows = credentials.rows
    }

    if (credentials.cols !== undefined) {
      initialTermSettings.cols = credentials.cols
    }

    this.context.debug('Stored initial terminal settings:', initialTermSettings)
  }

  private storePasswordIfEnabled(validatedCreds: Credentials): void {
    if (
      this.context.config.options.allowReplay &&
      typeof validatedCreds.password === 'string' &&
      validatedCreds.password !== ''
    ) {
      this.context.state.storedPassword = validatedCreds.password
      this.context.debug('Stored password for credential replay')
    }
  }

  private buildAuthCredentials(validatedCreds: Credentials, credentials: AuthCredentials): AuthCredentials {
    const authCredentials: AuthCredentials = {
      username: validatedCreds.username ?? credentials.username,
      host: validatedCreds.host ?? credentials.host,
      port: validatedCreds.port ?? credentials.port
    }

    if (validatedCreds.password !== undefined) {
      authCredentials.password = validatedCreds.password
    }

    if (validatedCreds.privateKey !== undefined) {
      authCredentials.privateKey = validatedCreds.privateKey
    }

    if (validatedCreds.passphrase !== undefined) {
      authCredentials.passphrase = validatedCreds.passphrase
    }

    this.context.state.targetHost = authCredentials.host
    this.context.state.targetPort = authCredentials.port
    this.context.state.username = authCredentials.username

    return authCredentials
  }

  private async performAuthentication(
    authCredentials: AuthCredentials
  ): Promise<{ sessionId: SessionId } | null> {
    const authResult = await this.context.services.auth.authenticate(authCredentials)

    if (authResult.ok) {
      return authResult.value
    }

    const errorMessage = this.normalizeAuthError(authResult.error.message)
    this.emitAuthFailure(errorMessage)
    return null
  }

  private normalizeAuthError(message: string): string {
    if (
      message.includes('Invalid credentials format') ||
      message.includes('Username is required') ||
      message.includes('No authentication method provided')
    ) {
      return 'Invalid credentials'
    }

    return message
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
    authCredentials: AuthCredentials,
    sessionId: SessionId
  ): Promise<{ id: string } | null> {
    // Create keyboard-interactive options with our handler
    const keyboardInteractiveOptions: KeyboardInteractiveOptions = {
      onKeyboardInteractive: this.keyboardInteractiveHandler
    }

    // Only set forwardAllPrompts if explicitly requested
    if (authCredentials.forwardAllKeyboardInteractivePrompts === true) {
      keyboardInteractiveOptions.forwardAllPrompts = true
    }

    const sshConfig = buildSSHConfig(
      authCredentials,
      sessionId,
      this.context.config,
      keyboardInteractiveOptions
    )

    // Pass the socket for host key verification communication
    sshConfig.socket = this.context.socket

    const sshResult = await this.context.services.ssh.connect(sshConfig)

    if (sshResult.ok) {
      return sshResult.value
    }

    // Emit connection-error event with structured error info (including algorithm debug data)
    this.emitConnectionError(
      sshResult.error,
      authCredentials.host,
      authCredentials.port
    )
    return null
  }

  private async connectTelnet(
    authCredentials: AuthCredentials,
    sessionId: SessionId
  ): Promise<{ id: string } | null> {
    const telnetService = this.context.services.telnet
    if (telnetService === undefined) {
      this.emitAuthFailure('Telnet is not enabled on this server')
      return null
    }

    const telnetConfig: TelnetConnectionConfig = {
      sessionId,
      host: authCredentials.host,
      port: authCredentials.port,
      username: authCredentials.username,
      timeout: this.context.config.telnet?.timeout ?? TELNET_DEFAULTS.TIMEOUT_MS,
      term: this.context.config.telnet?.term ?? TELNET_DEFAULTS.TERM,
      expectTimeout: this.context.config.telnet?.auth.expectTimeout ?? TELNET_DEFAULTS.EXPECT_TIMEOUT_MS,
    }

    if (authCredentials.password !== undefined && authCredentials.password !== '') {
      telnetConfig.password = authCredentials.password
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

    const result = await telnetService.connect(telnetConfig)

    if (result.ok) {
      return result.value
    }

    this.emitAuthFailure(result.error.message)
    return null
  }

  private finalizeAuthentication(
    authCredentials: AuthCredentials,
    sessionId: SessionId,
    connectionId: string
  ): void {
    // A reauthentication replaces the socket's session; free the old one
    const previousSessionId = this.context.state.sessionId
    if (previousSessionId !== null && previousSessionId !== sessionId) {
      this.context.services.sftp?.cancelSessionTransfers(previousSessionId)
      releaseSession(this.context.services, previousSessionId)
    }

    this.context.state.connectionId = connectionId
    this.context.state.sessionId = sessionId
    this.context.state.username = authCredentials.username

    // Clear authFailed flag on successful authentication. Always written:
    // the socket's copy may predate an authFailed another socket stored.
    const req = this.context.socket.request as SocketSessionRequest
    if (req.session !== undefined) {
      void writeSocketSession(req, clearAuthFailed, {
        onError: (stage, error) => {
          this.logSessionWriteError('clear_auth_failed', stage, error)
        }
      })
    }

    this.logAuthSuccess(authCredentials, connectionId)
    this.emitAuthSuccess(authCredentials)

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
   * Determine the error type from an SSH connection error message
   */
  private determineErrorType(message: string): ConnectionErrorPayload['errorType'] {
    const lowerMessage = message.toLowerCase()

    if (
      lowerMessage.includes('authentication') ||
      lowerMessage.includes('auth') ||
      lowerMessage.includes('password') ||
      lowerMessage.includes('permission denied')
    ) {
      return 'auth'
    }

    if (
      lowerMessage.includes('algorithm') ||
      lowerMessage.includes('handshake') ||
      lowerMessage.includes('no matching')
    ) {
      return 'algorithm'
    }

    if (
      lowerMessage.includes('timeout') ||
      lowerMessage.includes('timed out')
    ) {
      return 'timeout'
    }

    if (
      lowerMessage.includes('econnrefused') ||
      lowerMessage.includes('enotfound') ||
      lowerMessage.includes('connect') ||
      lowerMessage.includes('network') ||
      lowerMessage.includes('unreachable')
    ) {
      return 'network'
    }

    return 'unknown'
  }

  /**
   * Get a user-friendly title for the error type
   */
  private getErrorTitle(errorType: ConnectionErrorPayload['errorType']): string {
    switch (errorType) {
      case 'auth':
        return 'Authentication Failed'
      case 'algorithm':
        return 'Algorithm Mismatch'
      case 'timeout':
        return 'Connection Timeout'
      case 'network':
        return 'Connection Failed'
      case 'unknown':
      default:
        return 'SSH Connection Error'
    }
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
      void writeSocketSession(req, markAuthFailed, {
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
    const errorMessage = normalizeSSHErrorMessage(error)
    const errorType = this.determineErrorType(errorMessage)
    const title = this.getErrorTitle(errorType)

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
    const baseData = { reason, errorType }
    const combinedData = data === undefined
      ? baseData
      : { ...baseData, ...data }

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

  private emitAuthSuccess(credentials: AuthCredentials): void {
    const { socket, config } = this.context

    socket.emit(SOCKET_EVENTS.AUTHENTICATION, {
      action: 'auth_result',
      success: true
    })

    if (this.context.protocol === 'telnet') {
      // Telnet: simplified permissions (no host key verification, no SFTP)
      socket.emit(SOCKET_EVENTS.PERMISSIONS, {
        autoLog: config.options.autoLog,
        allowReplay: config.options.allowReplay,
        allowReconnect: config.options.allowReconnect,
        allowReauth: config.options.allowReauth,
      })
    } else {
      const hostKeyVerificationConfig = config.ssh.hostKeyVerification
      socket.emit(SOCKET_EVENTS.PERMISSIONS, {
        autoLog: config.options.autoLog,
        allowReplay: config.options.allowReplay,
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

  private logAuthAttempt(credentials: AuthCredentials): void {
    emitSocketLog(this.context, 'info', 'auth_attempt', 'Authentication attempt received', {
      data: this.buildAuthLogData(credentials)
    })
  }

  private logAuthSuccess(credentials: AuthCredentials, connectionId: string): void {
    emitSocketLog(this.context, 'info', 'auth_success', 'Authentication succeeded', {
      status: 'success',
      data: {
        host: credentials.host,
        port: credentials.port,
        connection_id: connectionId
      }
    })
  }

  private logAuthFailure(reason: string, data?: Record<string, unknown>): void {
    const combinedData =
      data === undefined || Object.keys(data).length === 0
        ? { reason }
        : { reason, ...data }

    emitSocketLog(this.context, 'warn', 'auth_failure', 'Authentication failed', {
      status: 'failure',
      reason,
      data: combinedData
    })
  }

  private buildAuthLogData(credentials: AuthCredentials): Record<string, unknown> {
    return {
      host: credentials.host,
      port: credentials.port,
      requested_username: credentials.username,
      password_present: credentials.password !== undefined && credentials.password !== '',
      private_key_present: credentials.privateKey !== undefined && credentials.privateKey !== '',
      passphrase_present: credentials.passphrase !== undefined && credentials.passphrase !== ''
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
