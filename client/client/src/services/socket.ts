// SolidJS Socket Service for WebSSH2 Client
import { createSignal, createEffect } from 'solid-js'
import type { Socket } from 'socket.io-client'
import { io } from 'socket.io-client'
import createDebug from 'debug'
import maskObject from 'jsmasker'

// Import state management
import {
  state,
  setState,
  setErrorMessage,
  // setIsLoginDialogOpen,
  setIsErrorDialogOpen,
  setSessionFooter,
  headerContent,
  setHeaderContent,
  setPromptData,
  setConnectionError,
  setIsConnectionErrorModalOpen,
  setHostKeyStatus,
  setHostKeySource,
  setHostKeyInfo,
  setHostKeyVerifyConfig,
  hostKeyVerifyConfig,
  setHostKeyPromptData,
  setIsHostKeyPromptOpen,
  setHostKeyMismatchData,
  setIsHostKeyMismatchOpen,
  setIsHostKeyRejectedOpen,
  setHostKeyRejectedReason,
  setConnectionInfo,
  protocol
} from '../stores/terminal.js'

// Import host key store
import * as hostKeyStore from './host-key-store.js'

// Import utilities
import {
  credentials,
  sanitizeClientAuthPayload,
  sanitizeClientAuthPayloadForLogging
} from '../stores/config.js'
import { createDebouncedResizeEmitter } from '../utils/terminalResize.js'
import { mergeAuthPayload } from '../utils/auth-payload.js'
import { readInjectedConfig } from '../utils/injected-config.js'
import { resolveTransports } from '../utils/transports.js'
import { resolveHandshakeAuth } from '../utils/handshake-auth.js'
import { parseConnectionInfo } from '../utils/connection-info.js'
import {
  RESIZE_DEBOUNCE_DELAY,
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS
} from '../constants.js'

// Import types
import type {
  ClientAuthenticatePayload,
  ClientResizePayload,
  ClientToServerEvents,
  ServerToClientEvents,
  PermissionsPayload,
  PromptPayload,
  PromptResponsePayload,
  ConnectionErrorPayload
} from '../types/events.d'
import type { WebSSH2Config } from '../types/config.d'

// Import prompt store
import { promptStore } from '../stores/prompt-store.js'
import { dispatchHeaderUpdate } from '../utils/header-dispatch.js'
// import type { ElementId } from '../../types/dom.d'

const debug = createDebug('webssh2-client:socket-service')

// Socket instance and reactive state
export const [socket, setSocket] = createSignal<Socket<
  ServerToClientEvents,
  ClientToServerEvents
> | null>(null)
export const [isConnected, setIsConnected] = createSignal(false)
export const [connectionStatus, setConnectionStatus] =
  createSignal<string>('Disconnected')
export const [connectionStatusColor, setConnectionStatusColor] =
  createSignal<string>('red')

// Configuration and callbacks
let config: WebSSH2Config | null = null
let writeToTerminal: ((data: string | Uint8Array) => void) | null = null
let onConnectCallback: (() => void) | null = null
let onDisconnectCallback: ((reason: string, extra?: unknown) => void) | null =
  null
let onDataCallback: ((chunk: string | Uint8Array) => void) | null = null
let focusTerminalCallback: (() => void) | null = null
// Login payload (may hold password, privateKey, passphrase). Kept only
// until the session no longer needs it; see clearStoredCredentials().
let storedFormData: Partial<ClientAuthenticatePayload> | null = null

// Terminal dimensions signal for reactive resizing
export const [terminalDimensions, setTerminalDimensions] = createSignal<{
  cols: number
  rows: number
}>({ cols: DEFAULT_TERMINAL_COLS, rows: DEFAULT_TERMINAL_ROWS })

const SOCKET_URL_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:'])

// The host of an injected socket.url when it may be used: a plain
// http(s)/ws(s) URL without credentials whose host is the page host or on
// the allowedHosts list. Otherwise null, with a warning.
function allowedSocketHost(
  configuredUrl: string,
  allowedHosts: unknown,
  pageHost: string
): string | null {
  let url: URL
  try {
    url = new URL(configuredUrl)
  } catch {
    console.warn('Ignoring invalid socket.url; using same-origin socket')
    return null
  }
  if (
    !SOCKET_URL_SCHEMES.has(url.protocol) ||
    url.host === '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    console.warn(
      'Ignoring socket.url: only http(s)/ws(s) URLs without credentials are allowed; using same-origin socket'
    )
    return null
  }
  const configuredHost = url.host.toLowerCase()
  const hostAllowed =
    configuredHost === pageHost.toLowerCase() ||
    (Array.isArray(allowedHosts) &&
      allowedHosts.some(
        (allowed) =>
          typeof allowed === 'string' &&
          allowed.toLowerCase() === configuredHost
      ))
  if (!hostAllowed) {
    console.warn(
      `Ignoring socket.url host "${url.host}": it does not match the page host "${pageHost}"; using same-origin socket`
    )
    return null
  }
  return url.host
}

// Resolve the Socket.IO endpoint. An injected socket.url is honored only
// when it is a plain http(s)/ws(s) URL whose host matches the page host or
// the injected allowedHosts list; anything else falls back to the
// same-origin URL. Only scheme and host are returned, rebuilt from the
// checked values, so Socket.IO cannot parse a different destination out
// of the path, userinfo or a custom scheme.
export function getWebSocketUrl(
  socketConfig: Partial<WebSSH2Config['socket']> | null | undefined,
  location: Pick<
    Location,
    'protocol' | 'host' | 'hostname' | 'port'
  > = window.location
): string {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const configuredUrl = socketConfig?.url
  if (configuredUrl != null && configuredUrl !== '') {
    const host = allowedSocketHost(
      configuredUrl,
      socketConfig?.allowedHosts,
      location.host
    )
    if (host !== null) {
      return `${protocol}//${host}`
    }
  }
  const host = location.hostname
  const port = location.port || (protocol === 'wss:' ? '443' : '80')
  return `${protocol}//${host}:${port}`
}

// Socket Service Class
export class SocketService {
  private readonly cleanupFunctions: Array<() => void> = []

  // Credential lifetime for the current socket: the server sends
  // 'permissions' (with allowReconnect) right after a successful
  // 'auth_result', so both must arrive before the stored login payload
  // can be released or kept for reconnect.
  private authSucceeded = false
  private reconnectPermissionReceived = false

  // Create a single debounced resize emitter for all resize events
  // This ensures consistent debouncing regardless of where resize is triggered from
  private readonly debouncedEmitResize = createDebouncedResizeEmitter(
    (dimensions: ClientResizePayload) => {
      const currentSocket = socket()
      if (currentSocket) {
        currentSocket.emit('resize', dimensions)
        debug('Resize emitted', dimensions)
      }
    },
    RESIZE_DEBOUNCE_DELAY
  )

  // Reactive effects will be set up when the service is initialized within a component

  // Track last dimensions to prevent redundant emissions from reactive effect
  private lastEmittedDimensions: { cols: number; rows: number } | null = null

  // This should be called from within a SolidJS component
  setupReactiveEffects() {
    // Auto-emit resize when terminal dimensions change
    createEffect(() => {
      const dims = terminalDimensions()
      const currentSocket = socket()
      if (currentSocket && isConnected() && dims.cols > 0 && dims.rows > 0) {
        // Check if dimensions actually changed
        if (
          !this.lastEmittedDimensions ||
          dims.cols !== this.lastEmittedDimensions.cols ||
          dims.rows !== this.lastEmittedDimensions.rows
        ) {
          debug('[RESIZE-REACTIVE] Reactive effect triggered:', dims)
          this.lastEmittedDimensions = { ...dims }
          this.debouncedEmitResize(dims)
        }
      }
    })

    // Update UI elements reactively
    createEffect(() => {
      const status = connectionStatus()
      const color = connectionStatusColor()
      this.updateStatusElement(status, color)
    })

    // Store cleanup functions if needed
    // Note: SolidJS automatically handles cleanup when the component unmounts
  }

  // Initialize socket with configuration
  initSocket(
    configObj: WebSSH2Config,
    connectCallback: () => void,
    disconnectCallback: (reason: string, extra?: unknown) => void,
    dataCallback: (chunk: string | Uint8Array) => void,
    writeFunction: (data: string | Uint8Array) => void,
    focusCallback: () => void
  ): void {
    config = configObj
    onConnectCallback = connectCallback
    onDisconnectCallback = disconnectCallback
    onDataCallback = dataCallback
    writeToTerminal = writeFunction
    focusTerminalCallback = focusCallback

    // Set up prompt store callbacks
    promptStore.setResponseCallback(submitPromptResponse)
    promptStore.setDisconnectCallback(() => this.closeConnection())

    debug('Socket service initialized')
  }

  // Set form data for authentication
  setFormData(formData: Partial<ClientAuthenticatePayload>): void {
    storedFormData = sanitizeClientAuthPayload(formData)
    debug('Form data stored', { port: storedFormData.port })
  }

  // Initialize socket connection
  initializeSocketConnection(): Socket<
    ServerToClientEvents,
    ClientToServerEvents
  > {
    debug('Initializing socket connection')
    // Keep storedFormData: it was just set for this connection attempt
    this.teardownSocket()
    this.authSucceeded = false
    this.reconnectPermissionReceived = false
    // A new connection starts with the prompt circuit breaker closed, so
    // prompts work again after the user reconnects from a tripped breaker
    promptStore.resetCircuitBreaker()

    const socketUrl = this.getWebSocketUrl()
    const socketPath = this.getSocketIOPath()
    debug('Socket connection details', { url: socketUrl, path: socketPath })

    const injectedSocket = readInjectedConfig()?.socket
    const transports = resolveTransports(injectedSocket?.transports)
    const auth = resolveHandshakeAuth(
      injectedSocket?.token,
      injectedSocket?.storedLogin
    )

    const newSocket = io(socketUrl, {
      path: socketPath,
      withCredentials: true,
      reconnection: false,
      timeout: 20000,
      transports,
      ...(auth === undefined ? {} : { auth })
    }) as Socket<ServerToClientEvents, ClientToServerEvents>

    setSocket(newSocket)

    this.setupSocketListeners(newSocket)
    return newSocket
  }

  // Close connection and forget any stored login credentials
  closeConnection(): void {
    this.teardownSocket()
    this.clearStoredCredentials()
  }

  // Drop the stored login payload (password, privateKey, passphrase)
  clearStoredCredentials(): void {
    if (storedFormData !== null) debug('Clearing stored credentials')
    storedFormData = null
  }

  // Whether a login payload is still held in memory
  hasStoredCredentials(): boolean {
    return storedFormData !== null
  }

  // Reconnect replays storedFormData, so keep it only while reconnect is
  // offered (never for Basic Auth, which has no reconnect button)
  private reconnectNeedsCredentials(): boolean {
    return state.allowReconnect && !state.isBasicAuthCookiePresent
  }

  // After a successful login, release the credentials once the server has
  // said whether reconnect is allowed and it is not
  private releaseCredentialsIfUnneeded(): void {
    if (
      this.authSucceeded &&
      this.reconnectPermissionReceived &&
      !this.reconnectNeedsCredentials()
    ) {
      this.clearStoredCredentials()
    }
  }

  private teardownSocket(): void {
    const currentSocket = socket()
    if (currentSocket) {
      debug('Closing connection')
      currentSocket.close()
      setSocket(null)
      setIsConnected(false)
    }
  }

  // Check if socket is currently connected
  isSocketConnected(): boolean {
    const currentSocket = socket()
    return currentSocket !== null && currentSocket.connected
  }

  // Retry authentication on existing socket connection
  // Used after auth failure to avoid creating new HTTP request (which would send cached Basic Auth)
  retryAuthentication(formData: Partial<ClientAuthenticatePayload>): void {
    const currentSocket = socket()
    if (currentSocket !== null && currentSocket.connected) {
      debug('Retrying authentication on existing socket')
      const sanitizedFormData = sanitizeClientAuthPayload(formData)
      storedFormData = sanitizedFormData
      this.authenticate(sanitizedFormData)
    } else {
      // Fall back to full reconnect if socket is gone
      debug('Socket not connected, falling back to full reconnect')
      this.setFormData(formData)
      this.initializeSocketConnection()
    }
  }

  // Emit data to server
  emitData(data: string): void {
    const currentSocket = socket()
    if (currentSocket) {
      currentSocket.emit('data', data)
    }
  }

  // Emit resize event (now debounced internally)
  emitResize(dimensions: ClientResizePayload): void {
    debug('[RESIZE-DIRECT] Direct emitResize called:', dimensions)
    // Use the debounced emitter to prevent flooding
    this.debouncedEmitResize(dimensions)
  }

  // Reauthenticate
  reauth(): void {
    if (state.allowReauth) {
      const currentSocket = socket()
      if (currentSocket) {
        debug('Reauthenticating')
        currentSocket.emit('control', 'reauth')
      }
    } else {
      console.warn('Reauthentication not permitted')
      setErrorMessage('Reauthentication not permitted')
      setIsErrorDialogOpen(true)
    }
  }

  // Replay credentials
  replayCredentials(): void {
    if (state.allowReplay) {
      const currentSocket = socket()
      if (currentSocket) {
        debug('Replaying credentials')
        currentSocket.emit('control', 'replayCredentials')
      }
    } else {
      console.warn('Credential replay not permitted')
      setErrorMessage('Credential replay not permitted')
      setIsErrorDialogOpen(true)
    }
  }

  // Handle keyboard-interactive prompt responses
  submitPromptResponses(responses: string[]): void {
    const currentSocket = socket()
    if (currentSocket) {
      debug('Submitting prompt responses', responses.length)
      currentSocket.emit('data', responses.join('\n'))
      setPromptData(null)
    }
  }

  // Private methods
  private getSocketIOPath(): string {
    const configPath = config?.socket?.path
    // If a custom (non-default) path was explicitly configured, respect it
    if (
      configPath !== undefined &&
      configPath !== '/ssh/socket.io' &&
      configPath !== '/telnet/socket.io'
    ) {
      return configPath
    }
    // Derive path from protocol
    return protocol() === 'telnet' ? '/telnet/socket.io' : '/ssh/socket.io'
  }

  private getWebSocketUrl(): string {
    return getWebSocketUrl(config?.socket)
  }

  private authenticate(
    formData: Partial<ClientAuthenticatePayload> | null = null
  ): void {
    const dims = terminalDimensions()
    const effectiveFormData = formData || storedFormData

    // Start with reactive credentials as base
    const baseCredentials = credentials()
    const mergedCredentials = mergeAuthPayload(
      baseCredentials,
      dims,
      effectiveFormData
    )

    const authCredentials = sanitizeClientAuthPayload(mergedCredentials)

    setState('term', authCredentials.term ?? null)
    const maskedContent = maskObject(authCredentials)
    debug('Authenticating', maskedContent)
    debug('Auth credentials check', {
      host: authCredentials.host,
      username: authCredentials.username,
      hasSocket: !!socket(),
      effectiveFormData: effectiveFormData
        ? sanitizeClientAuthPayloadForLogging(effectiveFormData)
        : null,
      baseCredentials: sanitizeClientAuthPayloadForLogging(baseCredentials)
    })

    const currentSocket = socket()
    if (
      authCredentials.host != null &&
      authCredentials.host !== '' &&
      authCredentials.username != null &&
      authCredentials.username !== '' &&
      currentSocket
    ) {
      currentSocket.emit('authenticate', authCredentials)
      setConnectionStatus('Authenticating...')
      setConnectionStatusColor('orange')
    } else {
      debug('Authentication failed - missing requirements', {
        host: authCredentials.host != null && authCredentials.host !== '',
        username:
          authCredentials.username != null && authCredentials.username !== '',
        socket: !!currentSocket
      })
      if (onDisconnectCallback) {
        onDisconnectCallback('auth_required')
      }
    }
  }

  private getTerminal(): void {
    const dims = terminalDimensions()
    const terminal = { cols: dims.cols ?? 0, rows: dims.rows ?? 0 }
    debug('Getting terminal (dimensions only)', terminal)
    const currentSocket = socket()
    if (currentSocket) currentSocket.emit('terminal', terminal)
  }

  private updateStatusElement(status: string, color: string): void {
    // Use reactive state instead of direct DOM manipulation
    setConnectionStatus(status)
    setConnectionStatusColor(color)
  }

  // Socket event handlers
  private setupSocketListeners(
    socketInstance: Socket<ServerToClientEvents, ClientToServerEvents>
  ): void {
    debug('Setting up socket listeners')

    // Authentication events
    socketInstance.on('authentication', (data) => {
      debug('Authentication event', data)
      switch (data.action) {
        case 'request_auth':
          this.authenticate()
          setConnectionStatus('Awaiting credentials...')
          setConnectionStatusColor('orange')
          break
        case 'auth_result':
          // A new login's connection-info, if any, follows this event; drop
          // the previous session's so a reauth never shows stale values
          setConnectionInfo(null)
          this.handleAuthResult({
            success: Boolean(data.success),
            ...(data.message != null && data.message !== ''
              ? { message: data.message }
              : {})
          })
          break
        case 'keyboard-interactive':
          if (data.prompts != null) {
            this.handleKeyboardInteractive({
              prompts: data.prompts,
              ...('name' in data &&
              typeof data.name === 'string' &&
              data.name !== ''
                ? { name: data.name }
                : {})
            })
          }
          break
        case 'reauth':
          if (onDisconnectCallback)
            onDisconnectCallback('reauth_required', socketInstance)
          break
        case 'dimensions':
          debug('[RESIZE-SERVER] Server requested dimensions')
          this.emitResize(terminalDimensions())
          break
        default:
          debug(`Unhandled authentication action: ${data.action}`)
          break
      }
    })

    // Permissions event
    socketInstance.on('permissions', (payload: PermissionsPayload) => {
      debug('Permissions', payload)
      Object.entries(payload).forEach(([key, value]) => {
        switch (key) {
          case 'allowReauth': {
            setState('allowReauth', Boolean(value))
            break
          }
          case 'allowReconnect': {
            setState('allowReconnect', Boolean(value))
            this.reconnectPermissionReceived = true
            break
          }
          case 'allowReplay': {
            setState('allowReplay', Boolean(value))
            break
          }
          case 'hostKeyVerification': {
            const hkvConfig = value as PermissionsPayload['hostKeyVerification']
            if (hkvConfig) {
              setHostKeyVerifyConfig(hkvConfig)
              debug('Host key verification config received', hkvConfig)
            }
            break
          }
          default: {
            debug(`Unhandled permission key: ${key}`)
            break
          }
        }
      })
      this.releaseCredentialsIfUnneeded()
    })

    // SFTP status event - indicates if SFTP is available
    socketInstance.on('sftp-status', (status) => {
      debug('SFTP status', status)
      // Import sftpStore dynamically to avoid circular dependency
      import('../stores/sftp-store.js')
        .then(({ sftpStore }) => {
          sftpStore.setStatus(status)
        })
        .catch((error: unknown) => {
          console.error('Failed to load the SFTP store for sftp-status:', error)
        })
    })

    // Terminal events
    socketInstance.on('getTerminal', () => this.getTerminal())
    socketInstance.on('data', (chunk: string | ArrayBuffer) => {
      if (chunk instanceof ArrayBuffer) {
        const bytes = new Uint8Array(chunk)
        if (writeToTerminal) writeToTerminal(bytes)
        if (onDataCallback) onDataCallback(bytes)
      } else {
        if (writeToTerminal) writeToTerminal(chunk)
        if (onDataCallback) onDataCallback(chunk)
      }
    })

    // Error events
    socketInstance.on('ssherror', (msg: string) => {
      debug('SSH Error', msg)
      if (onDisconnectCallback) onDisconnectCallback('ssh_error', msg)
    })

    // Connection error event (structured errors with debug info)
    socketInstance.on('connection-error', (payload: ConnectionErrorPayload) => {
      debug('Connection error received', payload)
      setConnectionError(payload)
      setIsConnectionErrorModalOpen(true)
      setState('isConnecting', false)

      // Set status based on error type for clarity
      switch (payload.errorType) {
        case 'auth':
          setConnectionStatus('Authentication failed')
          break
        case 'algorithm':
          setConnectionStatus('Negotiation failed')
          break
        case 'timeout':
          setConnectionStatus('Connection timed out')
          break
        case 'network':
          setConnectionStatus('Connection failed')
          break
        case 'dns':
          setConnectionStatus('Host not found')
          break
        default:
          setConnectionStatus('Connection failed')
      }
      setConnectionStatusColor('red')
    })

    // Negotiated algorithms (opt-in: the server sends this and sets
    // config.connectionInfo only when options.connectionInfo is enabled)
    socketInstance.on('connection-info', (payload: unknown) => {
      if (config?.connectionInfo !== true) {
        debug('connection-info ignored: not enabled in the client config')
        return
      }
      const info = parseConnectionInfo(payload)
      if (info === null) {
        debug('connection-info ignored: invalid payload')
        return
      }
      setConnectionInfo(info)
    })

    // Connection events
    socketInstance.on('connect', () => {
      debug('Connected to server')
      setState('isConnecting', false)
      setIsConnected(true)
      // WebSocket connected but SSH not authenticated yet - show connecting state
      setConnectionStatus('Connecting...')
      setConnectionStatusColor('orange')
      if (onConnectCallback) onConnectCallback()
    })

    socketInstance.on('connect_error', (error) => {
      debug('Connection error', error)
      setIsConnected(false)
      if (onDisconnectCallback) onDisconnectCallback('connect_error', error)
    })

    socketInstance.on('disconnect', (reason) => {
      debug('Disconnected', reason)
      setState('isConnecting', false)
      setIsConnected(false)
      setConnectionStatus(`WEBSOCKET SERVER DISCONNECTED: ${reason}`)
      setConnectionStatusColor('red')
      // Reset host key state and connection info on disconnect
      setConnectionInfo(null)
      setHostKeyStatus('none')
      setHostKeySource(null)
      setHostKeyInfo(null)
      setIsHostKeyPromptOpen(false)
      setIsHostKeyMismatchOpen(false)
      setIsHostKeyRejectedOpen(false)
      setHostKeyRejectedReason(null)
      // 'io client disconnect' is our own close: closeConnection() clears
      // credentials itself, and initializeSocketConnection() must keep the
      // payload it is about to send
      if (
        reason !== 'io client disconnect' &&
        !this.reconnectNeedsCredentials()
      ) {
        this.clearStoredCredentials()
      }
      if (onDisconnectCallback) onDisconnectCallback(reason)
    })

    // UI update events
    socketInstance.on('updateUI', (data) => {
      debug('UI Update', data)
      const { element, value } = data
      if (!element || value === undefined || value === null) {
        console.warn(
          'updateUI: Received invalid data from updateUI event:',
          data
        )
        return
      }

      // Handle UI updates by updating the appropriate SolidJS signals
      switch (element) {
        case 'footer': {
          const footerValue =
            typeof value === 'object' && value !== null && 'text' in value
              ? (value as { text: string }).text
              : String(value)
          setSessionFooter(footerValue)
          break
        }
        case 'status':
          this.updateStatusElement(String(value), 'green')
          break
        case 'header':
        case 'headerBackground': {
          const result = dispatchHeaderUpdate(element, value, headerContent())
          if (result.kind === 'update') {
            setHeaderContent(result.next)
          } else {
            debug(`Rejected ${element} update: %O`, value)
          }
          break
        }
        // 'headerStyle' is no longer a recognized element (#102). It falls
        // through to the default branch's debug log.
        default:
          // Unknown elements - log for debugging
          debug(`Unknown element update: ${element}`, value)
          break
      }
    })

    // Prompt events (generic prompt system)
    socketInstance.on('prompt', (payload: PromptPayload) => {
      debug('Prompt received', payload)
      if (payload.type === 'toast') {
        promptStore.addToast(payload)
      } else {
        promptStore.showPrompt(payload)
      }
    })

    // Host key verification events (SSH only — telnet has no host key exchange)
    if (protocol() !== 'telnet') {
      socketInstance.on('hostkey:verify', async (data) => {
        debug('Host key verify request', {
          host: data.host,
          port: data.port,
          algorithm: data.algorithm
        })
        const result = hostKeyStore.lookup(
          data.host,
          data.port,
          data.algorithm,
          data.key
        )

        if (result.status === 'trusted') {
          debug('Host key trusted by client store')
          socketInstance.emit('hostkey:verify-response', { action: 'trusted' })
          setHostKeyStatus('verified')
          setHostKeySource('client')
          setHostKeyInfo({
            host: data.host,
            port: data.port,
            algorithm: data.algorithm,
            fingerprint: data.fingerprint
          })
          return
        }

        if (result.status === 'mismatch') {
          debug('Host key mismatch detected by client store')
          socketInstance.emit('hostkey:verify-response', { action: 'reject' })
          setHostKeyStatus('mismatch')

          // Compute the stored key's fingerprint for display
          let storedFingerprint = '(unknown)'
          try {
            storedFingerprint = await hostKeyStore.computeFingerprint(
              result.storedKey
            )
          } catch {
            debug('Failed to compute stored key fingerprint')
          }

          setHostKeyMismatchData({
            host: data.host,
            port: data.port,
            algorithm: data.algorithm,
            fingerprint: data.fingerprint,
            storedFingerprint,
            storedAlgorithm: result.storedAlgorithm,
            source: 'client'
          })
          setIsHostKeyMismatchOpen(true)
          return
        }

        // Unknown key, and the server's policy rejects unknown keys: refuse
        // without offering a prompt (the server refuses an accept anyway)
        if (hostKeyVerifyConfig()?.unknownKeyAction === 'reject') {
          debug('Host key unknown, rejected by unknownKeyAction policy')
          socketInstance.emit('hostkey:verify-response', { action: 'reject' })
          setHostKeyStatus('none')
          setHostKeyRejectedReason(
            `The host key for ${data.host}:${data.port} is not in your trusted keys, and the server's policy refuses unknown host keys.`
          )
          setIsHostKeyRejectedOpen(true)
          return
        }

        // Unknown key - show prompt modal for user decision
        debug('Host key unknown, prompting user')
        setHostKeyPromptData(data)
        setIsHostKeyPromptOpen(true)
      })

      socketInstance.on('hostkey:verified', (data) => {
        debug('Host key verified', { source: data.source })
        setHostKeyStatus('verified')
        setHostKeySource(data.source)
        setHostKeyInfo({
          host: data.host,
          port: data.port,
          algorithm: data.algorithm,
          fingerprint: data.fingerprint
        })
      })

      socketInstance.on('hostkey:mismatch', (data) => {
        debug('Host key mismatch from server', { source: data.source })
        setHostKeyStatus('mismatch')
        setHostKeyMismatchData({
          host: data.host,
          port: data.port,
          algorithm: data.algorithm,
          fingerprint: data.presentedFingerprint ?? data.fingerprint ?? '',
          storedFingerprint: data.storedFingerprint,
          ...(data.storedAlgorithm === undefined
            ? {}
            : { storedAlgorithm: data.storedAlgorithm }),
          source: data.source
        })
        setIsHostKeyMismatchOpen(true)
      })

      socketInstance.on('hostkey:alert', (data) => {
        debug('Host key alert', { host: data.host, port: data.port })
        setHostKeyStatus('alert')
        setHostKeySource(null)
        setHostKeyInfo({
          host: data.host,
          port: data.port,
          algorithm: data.algorithm,
          fingerprint: data.fingerprint
        })
      })

      socketInstance.on('hostkey:rejected', (data) => {
        debug('Host key rejected', { reason: data.reason })
        setHostKeyStatus('none')
        setHostKeyRejectedReason(data.reason)
        setIsHostKeyRejectedOpen(true)
      })
    }
  }

  private handleAuthResult(result: {
    success: boolean
    message?: string
  }): void {
    debug('Auth result', result)
    setState('isConnecting', false)
    if (result.success) {
      setConnectionStatus('Connected')
      setConnectionStatusColor('green')
      this.authSucceeded = true
      this.releaseCredentialsIfUnneeded()
      if (focusTerminalCallback) focusTerminalCallback()
    } else {
      setConnectionStatus(`Authentication failed: ${result.message ?? ''}`)
      setConnectionStatusColor('red')
      // A retry always submits a fresh payload
      this.clearStoredCredentials()
      if (onDisconnectCallback)
        onDisconnectCallback('auth_failed', result.message)
    }
  }

  private handleKeyboardInteractive(data: {
    prompts: Array<{ prompt: string; echo: boolean }>
    name?: string
  }): void {
    debug('Keyboard interactive authentication', data)
    // Use the reactive prompt modal
    setPromptData({
      title:
        data.name != null && data.name !== ''
          ? data.name
          : 'Authentication Required',
      prompts: data.prompts
    })
  }
}

// Export singleton instance
export const socketService = new SocketService()

// Export utility functions for compatibility
export const setFormData = (formData: Partial<ClientAuthenticatePayload>) =>
  socketService.setFormData(formData)
export const closeConnection = () => socketService.closeConnection()
export const emitData = (data: string) => socketService.emitData(data)
export const initializeSocketConnection = () =>
  socketService.initializeSocketConnection()
export const initSocket = (
  configObj: WebSSH2Config,
  connectCallback: () => void,
  disconnectCallback: (reason: string, extra?: unknown) => void,
  dataCallback: (chunk: string | Uint8Array) => void,
  writeFunction: (data: string | Uint8Array) => void,
  focusCallback: () => void
) =>
  socketService.initSocket(
    configObj,
    connectCallback,
    disconnectCallback,
    dataCallback,
    writeFunction,
    focusCallback
  )
export const reauth = () => socketService.reauth()
export const replayCredentials = () => socketService.replayCredentials()
export const submitPromptResponses = (responses: string[]) =>
  socketService.submitPromptResponses(responses)
export const isSocketConnected = () => socketService.isSocketConnected()
export const retryAuthentication = (
  formData: Partial<ClientAuthenticatePayload>
) => socketService.retryAuthentication(formData)

/**
 * Submit a generic prompt response to the server
 */
export const submitPromptResponse = (response: PromptResponsePayload): void => {
  const currentSocket = socket()
  if (currentSocket !== null) {
    debug('Submitting prompt response', response.id, response.action)
    currentSocket.emit('prompt-response', response)
  }
}
