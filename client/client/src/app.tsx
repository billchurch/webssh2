import type { Component } from 'solid-js'
import {
  createSignal,
  onMount,
  onCleanup,
  Show,
  createEffect,
  createMemo
} from 'solid-js'
import createDebug from 'debug'

// Import existing utilities and types
import type { WebSSH2Config, TerminalSettings } from './types/config.d'
import {
  initializeConfig,
  initializeUrlParams,
  configWithUrlOverrides,
  allowedAuthMethods,
  sanitizeClientAuthPayload
} from './stores/config.js'
import { getBasicAuthCookie } from './utils/cookies.js'
import {
  checkSavedLog,
  setSessionFooter as setGlobalSessionFooter,
  startLogging,
  stopLogging,
  downloadLog,
  addToLog,
  clearLog
} from './services/logging.js'

// Import state management
import {
  state,
  setState,
  sessionFooter,
  setSessionFooter,
  errorMessage,
  setErrorMessage,
  loginError,
  setLoginError,
  isLoginDialogOpen,
  setIsLoginDialogOpen,
  isErrorDialogOpen,
  setIsErrorDialogOpen,
  isTerminalSettingsOpen,
  setIsTerminalSettingsOpen,
  showReconnectButton,
  setShowReconnectButton,
  headerContent,
  promptData,
  setPromptData,
  isSearchVisible,
  setIsSearchVisible,
  isSpecialKeysOpen,
  setIsSpecialKeysOpen,
  connectionError,
  setConnectionError,
  isConnectionErrorModalOpen,
  setIsConnectionErrorModalOpen,
  connectionMode,
  setConnectionMode,
  lockedHost,
  setLockedHost,
  lockedPort,
  setLockedPort,
  protocol,
  setProtocol,
  hostKeyPromptData,
  isHostKeyRejectedOpen,
  setIsHostKeyRejectedOpen,
  hostKeyRejectedReason,
  setHeaderContent
} from './stores/terminal.js'

// Import components
import {
  TerminalComponent,
  terminalManager,
  type TerminalActions
} from './components/Terminal'
import type { ClipboardSettings } from './lib/clipboard/terminal-clipboard-integration'
import { LoginModal } from './components/LoginModal'
import { ErrorModal, PromptModal } from './components/Modal'
import { ConnectionErrorModal } from './components/ConnectionErrorModal'
import { TerminalSettingsModal } from './components/TerminalSettingsModal'
import { MenuDropdown } from './components/MenuDropdown'
import { TerminalSearch } from './components/TerminalSearch'
import { SpecialKeysPanel } from './components/SpecialKeysPanel'
import { FileBrowser } from './components/sftp/index.js'
import { UniversalPrompt, ToastContainer } from './components/prompts'
import { HostKeyPromptModal } from './components/HostKeyPromptModal'
import { HostKeyMismatchModal } from './components/HostKeyMismatchModal'
import { HostKeyRejectedModal } from './components/HostKeyRejectedModal'
import { HostKeyStatusIndicator } from './components/HostKeyStatusIndicator'
import { ConnectionInfoIndicator } from './components/ConnectionInfoIndicator'
import { sftpStore } from './stores/sftp-store.js'
import { promptStore } from './stores/prompt-store.js'

// Import socket service
import {
  socketService,
  socket,
  setTerminalDimensions,
  submitPromptResponses,
  submitPromptResponse,
  connectionStatus,
  connectionStatusColor,
  isSocketConnected,
  retryAuthentication
} from './services/socket.js'
import * as hostKeyStore from './services/host-key-store.js'
import { loadServerAuthMethods } from './services/config.js'

// Import types
import type { ClientAuthenticatePayload } from './types/events.d'
import type { TerminalRef } from './lib/xterm-solid/types'
import type { ITerminalOptions } from '@xterm/xterm'

// Import utilities
import { getSearchShortcut, matchesShortcut } from './utils/os-detection'
import { shouldCaptureKey } from './utils/keyboard-capture'
import { getStoredSettings } from './utils/settings'
import { defaultSettings } from './utils/index'
import { resolveHeaderFromConfig } from './utils/header.js'

// Import CSS
import './app.css'

const debug = createDebug('webssh2-client:app')

// Initialize connection mode from config
function applyConnectionMode(cfg: WebSSH2Config): void {
  if (cfg.connectionMode !== undefined) {
    setConnectionMode(cfg.connectionMode)
  }
  if (cfg.lockedHost !== undefined) {
    setLockedHost(cfg.lockedHost)
  }
  if (cfg.lockedPort !== undefined) {
    setLockedPort(cfg.lockedPort)
  }
  if (cfg.protocol !== undefined) {
    setProtocol(cfg.protocol)
  }
}

// "ssh://host:port" (or telnet://) for the footer, or null without a host
function sessionFooterFor(cfg: WebSSH2Config): string | null {
  const footerProtocol = cfg.protocol === 'telnet' ? 'telnet' : 'ssh'
  return cfg.ssh.host != null && cfg.ssh.host !== ''
    ? `${footerProtocol}://${cfg.ssh.host}:${cfg.ssh.port}`
    : null
}

const App: Component = () => {
  const [config, setConfig] = createSignal<WebSSH2Config>()
  const [_isTerminalVisible, setIsTerminalVisible] = createSignal(false)
  const [terminalActions, setTerminalActions] = createSignal<TerminalActions>()
  const [authMethodLoadFailed, setAuthMethodLoadFailed] = createSignal(false)
  // Track when retrying after connection error (to reuse socket instead of reconnecting)
  const [isRetryingAuth, setIsRetryingAuth] = createSignal(false)

  let terminalRef: TerminalRef | undefined

  // Debug effect for login dialog state
  createEffect(() => {
    debug('LoginDialog state changed:', isLoginDialogOpen())
  })

  // Resolves the effective background for the header bar.
  //
  // - When theming is disabled, return undefined so the existing header.background
  //   (PR-99-pre behavior) is used unchanged.
  // - When theming is enabled and headerBackground is 'followTerminal', return
  //   the currently-resolved terminal theme background (falling back to the
  //   configured header.background when the theme does not declare one).
  // - For 'independent' / 'locked' modes, return undefined (no override).
  const headerBackground = createMemo<string | undefined>(() => {
    const cfg = config()
    if (cfg === undefined) {
      return undefined
    }
    const theming = cfg.theming
    if (theming?.enabled !== true) {
      return undefined
    }
    if (theming.headerBackground !== 'followTerminal') {
      return undefined
    }
    const actions = terminalActions()
    const themeBg = actions?.getCurrentThemeBackground()
    if (themeBg !== undefined && themeBg !== '') {
      return themeBg
    }
    return cfg.header.background
  })

  onMount(async () => {
    try {
      // This console.log is intentional and should not be changed to debug
      console.log(`Initializing WebSSH2 client - ${BANNER_STRING}`)

      // Initialize reactive config and URL params
      initializeConfig()
      const cleanupUrlListener = initializeUrlParams()
      const serverConfigResult = await loadServerAuthMethods()
      if (!serverConfigResult.ok) {
        debug('Server config load failed, using fallback auth methods')
        setAuthMethodLoadFailed(true)
      }

      // Handle cleanup on component unmount
      onCleanup(() => cleanupUrlListener())

      // Note: Basic auth cookie handling may need to be integrated with reactive config
      const basicAuthCookie = getBasicAuthCookie()
      setState(
        'isBasicAuthCookiePresent',
        basicAuthCookie != null && basicAuthCookie !== ''
      )

      // Use reactive config with URL overrides
      const initialConfig = configWithUrlOverrides()
      setConfig(initialConfig)

      applyConnectionMode(initialConfig)

      // Set session footer
      const footer = sessionFooterFor(initialConfig)
      setSessionFooter(footer)
      setGlobalSessionFooter(footer)

      // Resolve header from injected server config BEFORE socket init so that
      // any queued or subsequent socket 'header'/'headerBackground'/'headerStyle'
      // events extend this seed rather than race against it. The guard ensures
      // we only seed once — socket events update the signal in services/socket.ts
      // from there.
      if (headerContent() == null) {
        const resolved = resolveHeaderFromConfig(config())
        if (resolved != null) {
          setHeaderContent(resolved)
        }
      }

      // Initialize socket service
      socketService.initSocket(
        initialConfig,
        onConnect,
        onDisconnect,
        onData,
        writeToTerminal,
        focusTerminal
      )

      // Set up prompt store error callback (for circuit breaker)
      promptStore.setShowErrorCallback((message: string) => {
        setErrorMessage(message)
        setIsErrorDialogOpen(true)
      })

      // Set up reactive effects within the SolidJS context
      socketService.setupReactiveEffects()

      // Check for saved session log
      checkSavedLog()

      // Initialize loggedData state based on localStorage
      const hasSessionLog = globalThis.localStorage.getItem(
        'webssh2_session_log'
      )
      setState('loggedData', hasSessionLog != null && hasSessionLog !== '')
      debug(
        'Initialized loggedData state:',
        hasSessionLog != null && hasSessionLog !== ''
      )

      // Initialize connection
      initializeConnection(initialConfig)

      debug('WebSSH2 client initialized', {
        autoConnect: initialConfig.autoConnect,
        loginDialogOpen: isLoginDialogOpen()
      })
    } catch (error) {
      console.error('Initialization error:', error)
      handleError('Initialization error:', error)
    }
  })

  // Set up global keyboard shortcuts
  onMount(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      // Check if this key should be captured by the terminal
      const storedSettings = getStoredSettings() as Partial<TerminalSettings>
      const keyboardCaptureSettings =
        storedSettings.keyboardCapture || defaultSettings.keyboardCapture

      if (shouldCaptureKey(event, keyboardCaptureSettings)) {
        // Key should be captured by terminal, don't handle it here
        return
      }

      const searchShortcut = getSearchShortcut()

      // Check if this matches our search shortcut
      if (matchesShortcut(event, searchShortcut)) {
        // Prevent browser search
        event.preventDefault()
        event.stopPropagation()

        // Toggle search visibility
        const wasVisible = isSearchVisible()
        setIsSearchVisible(!wasVisible)

        // Focus terminal if closing search, don't focus if opening (search component will handle that)
        if (wasVisible) {
          const actions = terminalActions()
          if (actions) {
            // Clear search decorations/highlights
            actions.search.clearDecorations()

            // Use requestAnimationFrame to ensure DOM cleanup before focusing
            requestAnimationFrame(() => {
              actions.focus()
            })
          }
        }
      }
    }

    // Add global event listener
    document.addEventListener('keydown', handleKeydown)

    // Cleanup on unmount
    onCleanup(() => {
      document.removeEventListener('keydown', handleKeydown)
    })
  })

  onCleanup(() => {
    debug('App cleanup')
    socketService.closeConnection()
  })

  // Terminal event handlers
  const handleTerminalReady = (ref: TerminalRef) => {
    debug('Terminal ready')
    terminalRef = ref
    // Note: terminalManager.setTerminalRef is called by the TerminalComponent itself

    // Set initial dimensions
    if (ref.terminal) {
      const dims = { cols: ref.terminal.cols, rows: ref.terminal.rows }
      setTerminalDimensions(dims)
      debug('Terminal dimensions set:', dims)
    }

    setIsTerminalVisible(true)
  }

  // Socket event handlers
  const onConnect = () => {
    setShowReconnectButton(false)
    setIsErrorDialogOpen(false)
    setState('sessionLogEnable', false)
    setState('loggedData', false)
    debug('Connected to server')
  }

  const handleAuthFailed = (details?: unknown) => {
    if (state.isBasicAuthCookiePresent) {
      // Basic Auth users can't re-enter credentials via modal - show error instead
      setErrorMessage(
        typeof details === 'string' && details !== ''
          ? details
          : 'Authentication failed'
      )
      setIsErrorDialogOpen(true)
      commonPostDisconnectTasks()
    } else {
      // Modal auth users can retry with different credentials
      if (typeof details === 'string' && details !== '') {
        setLoginError(details)
      }
      setIsLoginDialogOpen(true)
    }
  }

  const showDisconnectError = (reason: string, details?: unknown) => {
    setErrorMessage(typeof details === 'string' ? details : reason)
    setIsErrorDialogOpen(true)
    commonPostDisconnectTasks()
  }

  const onDisconnect = (reason: string, details?: unknown) => {
    debug('Disconnected:', reason)

    // Always reset SFTP state on disconnect - the session is no longer valid
    sftpStore.reset()

    switch (reason) {
      case 'auth_required':
        setLoginError(null)
        setIsLoginDialogOpen(true)
        break
      case 'auth_failed':
        handleAuthFailed(details)
        break
      case 'reauth_required':
        debug('Reauth required')
        setState('reauthRequired', true)
        setIsLoginDialogOpen(true)
        break
      case 'error':
      case 'ssh_error':
        if (state.reauthRequired) {
          setState('reauthRequired', false)
        } else {
          showDisconnectError(reason, details)
        }
        break
      default:
        showDisconnectError(`Disconnected: ${reason}`, details)
        break
    }
  }

  const textDecoder = new TextDecoder()
  const onData = (data: string | Uint8Array) => {
    const text = typeof data === 'string' ? data : textDecoder.decode(data)
    addToLog(text)
  }

  const writeToTerminal = (data: string | Uint8Array) => {
    const actions = terminalActions()
    if (actions) {
      actions.write(data)
    } else {
      // Fallback to manager if reactive actions not available yet
      terminalManager.writeToTerminal(data)
    }
  }

  const focusTerminal = () => {
    const actions = terminalActions()
    if (actions) {
      actions.focus()
    } else {
      // Fallback to manager if reactive actions not available yet
      terminalManager.focusTerminal()
    }
  }

  // UI event handlers
  const handleLogin = (formData: Partial<ClientAuthenticatePayload>) => {
    debug('Handling login', { host: formData.host, port: formData.port })
    setLoginError(null)

    // If retrying after connection error and socket is still connected,
    // reuse the existing socket to avoid triggering browser's cached Basic Auth
    if (isRetryingAuth() && isSocketConnected()) {
      debug('Retrying authentication on existing socket')
      setIsRetryingAuth(false)
      retryAuthentication(formData)
      return
    }

    setIsRetryingAuth(false)
    connectToServer(formData)
  }

  const handleTerminalSettings = (settings: Record<string, unknown>) => {
    debug('handleTerminalSettings called with:', settings)
    const actions = terminalActions()
    if (actions) {
      // Apply terminal display settings
      actions.applySettings(settings as Partial<ITerminalOptions>)

      // Apply clipboard settings if they exist
      const clipboardSettings: Partial<ClipboardSettings> = {}
      if ('clipboardAutoSelectToCopy' in settings) {
        clipboardSettings.autoSelectToClipboard = settings[
          'clipboardAutoSelectToCopy'
        ] as boolean
        debug(
          'Setting autoSelectToClipboard to:',
          settings['clipboardAutoSelectToCopy']
        )
      }
      if ('clipboardEnableMiddleClickPaste' in settings) {
        clipboardSettings.enableMiddleClickPaste = settings[
          'clipboardEnableMiddleClickPaste'
        ] as boolean
        debug(
          'Setting enableMiddleClickPaste to:',
          settings['clipboardEnableMiddleClickPaste']
        )
      }
      if ('clipboardEnableKeyboardShortcuts' in settings) {
        clipboardSettings.enableKeyboardShortcuts = settings[
          'clipboardEnableKeyboardShortcuts'
        ] as boolean
        debug(
          'Setting enableKeyboardShortcuts to:',
          settings['clipboardEnableKeyboardShortcuts']
        )
      }

      if (Object.keys(clipboardSettings).length > 0) {
        debug('Updating clipboard settings:', clipboardSettings)
        actions.clipboard.updateSettings(clipboardSettings)
      } else {
        debug(
          'No clipboard settings to update or clipboard actions not available'
        )
      }
    } else {
      // Fallback to manager if reactive actions not available yet
      debug('Using fallback terminalManager')
      terminalManager.applyTerminalSettings(settings)
    }
  }

  const handleReconnect = () => {
    setShowReconnectButton(false)
    setIsErrorDialogOpen(false)
    const actions = terminalActions()
    if (actions) {
      actions.reset()
    } else {
      // Fallback to manager if reactive actions not available yet
      terminalManager.resetTerminal()
    }
    connectToServer()
  }

  const handlePromptSubmit = (responses: string[]) => {
    // Handle keyboard interactive authentication responses
    debug('Prompt responses:', responses)
    submitPromptResponses(responses)
  }

  // Menu handlers
  const handleStartLog = () => {
    startLogging()
  }

  const handleStopLog = () => {
    stopLogging()
  }

  const handleDownloadLog = () => {
    downloadLog()
  }

  const handleClearLog = () => {
    clearLog()
  }

  const handleReplayCredentials = () => {
    socketService.replayCredentials()
  }

  const handleReauth = () => {
    socketService.reauth()
  }

  const handleSearch = () => {
    setIsSearchVisible(!isSearchVisible())
  }

  const handleSpecialKeys = () => {
    setIsSpecialKeysOpen(!isSpecialKeysOpen())
  }

  const handleFileBrowser = () => {
    if (sftpStore.isOpen) {
      sftpStore.close()
    } else {
      sftpStore.open()
    }
  }

  // Utility functions
  const connectToServer = (formData?: Partial<ClientAuthenticatePayload>) => {
    debug('Connecting to server')
    const currentConfig = config()
    if (!currentConfig) return

    if (state.isConnecting) return

    if (state.reauthRequired) {
      setState('reauthRequired', false)
      const actions = terminalActions()
      if (actions) {
        actions.reset()
      } else {
        // Fallback to manager if reactive actions not available yet
        terminalManager.resetTerminal()
      }
    }

    setState('isConnecting', true)
    const sanitizedFormData = formData
      ? sanitizeClientAuthPayload(formData)
      : undefined
    if (sanitizedFormData) socketService.setFormData(sanitizedFormData)
    socketService.initializeSocketConnection()

    // Show terminal - header will be set by server via updateUI events
    if (terminalRef) {
      setIsTerminalVisible(true)
    }
  }

  const commonPostDisconnectTasks = () => {
    setState('isConnecting', false)
    if (state.sessionLogEnable) {
      downloadLog()
    }
    resetApplication()
    if (state.allowReconnect && !state.isBasicAuthCookiePresent) {
      setShowReconnectButton(true)
    }
  }

  const resetApplication = () => {
    setState('sessionLogEnable', false)
  }

  const handleError = (message: string, error: unknown) => {
    console.error('Error:', message, error)
    setState('isConnecting', false)
    setErrorMessage(message)
    setIsErrorDialogOpen(true)
  }

  const initializeConnection = (currentConfig: WebSSH2Config) => {
    debug('Initializing connection', { autoConnect: currentConfig.autoConnect })
    try {
      if (currentConfig.autoConnect) {
        const loginInfo: Partial<ClientAuthenticatePayload> = {}
        if (currentConfig.ssh.host != null && currentConfig.ssh.host !== '')
          loginInfo.host = currentConfig.ssh.host
        loginInfo.port = currentConfig.ssh.port
        if (
          currentConfig.ssh.username != null &&
          currentConfig.ssh.username !== ''
        )
          loginInfo.username = currentConfig.ssh.username
        connectToServer(loginInfo)
      } else {
        // Show login dialog when autoConnect is false
        debug('Setting login dialog to open')
        // Component is already mounted (called from onMount), so we can set state directly
        setIsLoginDialogOpen(true)
      }
    } catch (error) {
      handleError('Connection initialization failed', error)
    }
  }

  return (
    <div class="flex size-full flex-col overflow-hidden bg-black text-neutral-100">
      {/* Modals */}
      {(() => {
        // Build LoginModal props, conditionally including locked values
        const baseProps = {
          isOpen: isLoginDialogOpen(),
          onClose: () => {
            debug('Closing login dialog')
            setIsLoginDialogOpen(false)
            setLoginError(null)
          },
          onSubmit: handleLogin,
          onOptionsClick: () => setIsTerminalSettingsOpen(true),
          initialValues: config()
            ? (Object.fromEntries(
                Object.entries({
                  ...(config()!.ssh.host != null && config()!.ssh.host !== ''
                    ? { host: config()!.ssh.host }
                    : {}),
                  ...(config()!.ssh.port && { port: config()!.ssh.port }),
                  ...(config()!.ssh.username != null &&
                  config()!.ssh.username !== ''
                    ? { username: config()!.ssh.username }
                    : {})
                }).filter(([_, value]) => value != null)
              ) as Partial<ClientAuthenticatePayload>)
            : undefined,
          allowedAuthMethods: allowedAuthMethods(),
          authMethodLoadFailed: authMethodLoadFailed(),
          errorMessage: loginError(),
          connectionMode: connectionMode()
        }

        const host = lockedHost()
        const port = lockedPort()

        // Only add lockedHost/lockedPort when defined (exactOptionalPropertyTypes)
        if (host !== null && port !== null) {
          return (
            <LoginModal {...baseProps} lockedHost={host} lockedPort={port} />
          )
        }
        return <LoginModal {...baseProps} />
      })()}

      <ErrorModal
        isOpen={isErrorDialogOpen()}
        onClose={() => setIsErrorDialogOpen(false)}
        message={
          errorMessage() != null && errorMessage() !== ''
            ? errorMessage()!
            : 'An error occurred'
        }
      />

      <ConnectionErrorModal
        isOpen={isConnectionErrorModalOpen()}
        onClose={() => {
          setIsConnectionErrorModalOpen(false)
          setConnectionError(null)
        }}
        onRetry={() => {
          setIsConnectionErrorModalOpen(false)
          setConnectionError(null)
          // Set flag to indicate we're retrying after error - should reuse existing socket
          setIsRetryingAuth(true)
          setIsLoginDialogOpen(true)
        }}
        error={connectionError()}
      />

      <TerminalSettingsModal
        isOpen={isTerminalSettingsOpen()}
        onClose={() => setIsTerminalSettingsOpen(false)}
        onSave={handleTerminalSettings}
      />

      <Show when={promptData()}>
        <PromptModal
          isOpen={!!promptData()}
          onClose={() => setPromptData(null)}
          title={
            promptData()?.title != null && promptData()?.title !== ''
              ? promptData()!.title!
              : 'Authentication Required'
          }
          prompts={promptData()?.prompts || []}
          onSubmit={handlePromptSubmit}
        />
      </Show>

      {/* Host Key Verification Modals (SSH only) */}
      <Show when={protocol() !== 'telnet'}>
        <HostKeyPromptModal
          onAccept={(remember) => {
            const data = hostKeyPromptData()
            if (data) {
              const sock = socket()
              if (sock) {
                sock.emit('hostkey:verify-response', { action: 'accept' })
              }
              if (remember) {
                hostKeyStore.store(
                  data.host,
                  data.port,
                  data.algorithm,
                  data.key
                )
              }
            }
          }}
          onReject={() => {
            const sock = socket()
            if (sock) {
              sock.emit('hostkey:verify-response', { action: 'reject' })
            }
          }}
        />

        <HostKeyMismatchModal
          onDismiss={() => {
            setIsLoginDialogOpen(true)
          }}
        />

        <HostKeyRejectedModal
          isOpen={isHostKeyRejectedOpen()}
          reason={
            hostKeyRejectedReason() != null && hostKeyRejectedReason() !== ''
              ? hostKeyRejectedReason()!
              : 'Connection refused by host key policy'
          }
          onDismiss={() => {
            setIsHostKeyRejectedOpen(false)
            setIsLoginDialogOpen(true)
          }}
        />
      </Show>

      {/* Reconnect Button */}
      <Show when={showReconnectButton()}>
        <button
          type="button"
          class="fixed top-1/2 left-1/2 z-1001 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-blue-600 px-5 py-2 text-sm text-white shadow-sm hover:bg-blue-700 focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:outline-hidden"
          onClick={handleReconnect}
        >
          Reconnect
        </button>
      </Show>

      {/* Toast notifications (always rendered) */}
      <ToastContainer />

      {/* Universal prompts (conditionally rendered) */}
      <Show when={promptStore.activePrompt !== null}>
        <UniversalPrompt
          prompt={promptStore.activePrompt!}
          onResponse={(response) => {
            submitPromptResponse(response)
            promptStore.dismissPrompt(
              response.id,
              response.action,
              response.inputs
            )
          }}
          onDismiss={() =>
            promptStore.dismissPrompt(promptStore.activePrompt!.id)
          }
        />
      </Show>

      {/* Main Container */}
      <div class="flex min-h-0 flex-1 flex-col">
        {/* Header */}
        <Show when={headerContent()}>
          <div
            class="z-99 h-6 w-full shrink-0 border-b border-neutral-200 text-center leading-6 text-white"
            style={(() => {
              const header = headerContent()!
              const themedBg = headerBackground()

              // Theming-enabled override: when headerBackground mode resolves
              // to a color (followTerminal mode), inline-style it so it wins.
              if (themedBg !== undefined && themedBg !== '') {
                return { 'background-color': themedBg }
              }

              if (header.background !== undefined) {
                return { 'background-color': header.background }
              }

              return { 'background-color': '#000' }
            })()}
          >
            {headerContent()?.text}
          </div>
        </Show>

        {/* Terminal Container */}
        <Show
          when={config()}
          fallback={
            <div class="flex flex-1 items-center justify-center bg-black">
              <div class="text-neutral-400">Initializing...</div>
            </div>
          }
        >
          <div class="relative min-h-0 w-full flex-1 overflow-hidden">
            <TerminalComponent
              config={config()!}
              onTerminalReady={handleTerminalReady}
              onTerminalMounted={setTerminalActions}
              class="size-full"
            />
            <TerminalSearch terminalActions={terminalActions()} />
            <SpecialKeysPanel onSendKey={focusTerminal} />
          </div>
        </Show>

        {/* SFTP File Browser (not available for telnet) */}
        <Show when={protocol() !== 'telnet'}>
          <FileBrowser />
        </Show>

        {/* Bottom Bar */}
        <div class="z-99 flex h-6 shrink-0 items-center border-t border-neutral-200 bg-neutral-800 text-neutral-100">
          {/* Menu */}
          <MenuDropdown
            onStartLog={handleStartLog}
            onStopLog={handleStopLog}
            onDownloadLog={handleDownloadLog}
            onClearLog={handleClearLog}
            onReplayCredentials={handleReplayCredentials}
            onReauth={handleReauth}
            onTerminalSettings={() => setIsTerminalSettingsOpen(true)}
            onSearch={handleSearch}
            onSpecialKeys={handleSpecialKeys}
            onFileBrowser={handleFileBrowser}
          />

          {/* Footer and Status */}
          <div class="inline-block border-l border-neutral-200 px-[10px] text-left">
            {sessionFooter()}
          </div>
          <Show when={protocol() !== 'telnet'}>
            <HostKeyStatusIndicator />
            <ConnectionInfoIndicator />
          </Show>
          <output
            id="status"
            class={`z-100 inline-block border-x border-neutral-200 px-[10px] text-left text-white ${(() => {
              const color = connectionStatusColor()
              if (color === 'green') return 'bg-green-700'
              if (color === 'red') return 'bg-red-700'
              if (color === 'orange') return 'bg-orange-700'
              return ''
            })()}`}
          >
            {connectionStatus()}
          </output>
        </div>
      </div>
    </div>
  )
}

export default App
