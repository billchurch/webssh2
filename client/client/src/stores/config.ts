// client/src/js/stores/config.ts
import { createSignal, createMemo, createRoot } from 'solid-js'
import createDebug from 'debug'
import maskObject from 'jsmasker'
import { isObject, mergeDeep } from '../utils/index.js'
import { readInjectedConfig } from '../utils/injected-config.js'
import { DEFAULT_AUTH_METHODS } from '../constants.js'
import type {
  ClientThemingConfig,
  SSHAuthMethod,
  WebSSH2Config
} from '../types/config.d'
import type { ClientAuthenticatePayload } from '../types/events.d'

const debug = createDebug('webssh2-client:config-store')

// Default configuration
const defaultConfig: WebSSH2Config = {
  socket: {
    url: null,
    path: '/ssh/socket.io'
  },
  ssh: {
    host: null,
    port: 22,
    username: null,
    password: null,
    privateKey: '',
    passphrase: '',
    sshterm: 'xterm-color'
  },
  terminal: {
    cursorBlink: true,
    scrollback: 10000,
    tabStopWidth: 8,
    bellStyle: 'sound',
    fontSize: 14,
    fontFamily: 'courier-new, courier, monospace',
    letterSpacing: 0,
    lineHeight: 1,
    logLevel: 'info',
    clipboardAutoSelectToCopy: true,
    clipboardEnableMiddleClickPaste: true,
    clipboardEnableKeyboardShortcuts: true,
    keyboardCapture: {
      captureEscape: false,
      captureCtrlB: false,
      customCaptureKeys: []
    },
    shiftEnterNewline: false,
    promptSounds: {
      enabled: false,
      severities: {
        info: true,
        warning: true,
        error: true,
        success: true
      }
    }
  },
  header: {
    text: null,
    background: '#000'
  },
  allowedAuthMethods: [...DEFAULT_AUTH_METHODS],
  autoConnect: false,
  logLevel: 'info',
  theming: { enabled: false }
}

// Reactive config store
export const [config, setConfig] = createSignal<WebSSH2Config>(defaultConfig)
const knownAuthMethodSet = new Set(DEFAULT_AUTH_METHODS)

export const coerceAuthMethods = (methods: unknown): SSHAuthMethod[] => {
  if (!Array.isArray(methods)) {
    return [...DEFAULT_AUTH_METHODS]
  }

  const normalized: SSHAuthMethod[] = []
  for (const value of methods) {
    if (
      typeof value === 'string' &&
      knownAuthMethodSet.has(value as SSHAuthMethod) &&
      !normalized.includes(value as SSHAuthMethod)
    ) {
      normalized.push(value as SSHAuthMethod)
    }
  }

  return normalized.length > 0 ? normalized : [...DEFAULT_AUTH_METHODS]
}

export const allowedAuthMethods = () =>
  coerceAuthMethods(config().allowedAuthMethods)

export const sanitizeClientAuthPayload = <
  T extends Partial<ClientAuthenticatePayload>
>(
  payload: T
): Partial<ClientAuthenticatePayload> => {
  const methods = allowedAuthMethods()
  const sanitized = { ...payload } as Partial<ClientAuthenticatePayload>

  if (!methods.includes('password')) {
    delete sanitized.password
  } else if (
    typeof sanitized.password === 'string' &&
    sanitized.password.trim().length === 0
  ) {
    delete sanitized.password
  }

  if (!methods.includes('publickey')) {
    delete sanitized.privateKey
    delete sanitized.passphrase
  } else {
    const privateKeyValue =
      typeof sanitized.privateKey === 'string'
        ? sanitized.privateKey.trim()
        : ''
    if (!privateKeyValue) {
      delete sanitized.privateKey
      delete sanitized.passphrase
    } else if (
      typeof sanitized.passphrase === 'string' &&
      sanitized.passphrase.trim().length === 0
    ) {
      delete sanitized.passphrase
    }
  }

  return sanitized
}

// Sanitization alone leaves credentials for allowed auth methods in
// cleartext — never log its output directly (issue #112)
export const sanitizeClientAuthPayloadForLogging = <
  T extends Partial<ClientAuthenticatePayload>
>(
  payload: T
): Partial<ClientAuthenticatePayload> =>
  maskObject(sanitizeClientAuthPayload(payload))

// URL parameters signal
export const [urlParams, setUrlParams] = createSignal<URLSearchParams>(
  new URLSearchParams()
)

// Credentials accepted as URL parameters. They are read once, kept in
// memory and removed from the address bar so they do not linger in
// history or leak through Referer headers.
const URL_CREDENTIAL_PARAMS = ['password', 'privateKey', 'passphrase'] as const

let retainedUrlCredentials = new URLSearchParams()

// Current URL parameters plus any credentials scrubbed from the address bar
const readUrlParams = (): URLSearchParams => {
  const params = new URLSearchParams(window.location.search)
  for (const [key, value] of retainedUrlCredentials.entries()) {
    if (!params.has(key)) {
      params.set(key, value)
    }
  }
  return params
}

// Remove credential parameters from the address bar, keeping their values
// in memory for configWithUrlOverrides()
export function scrubUrlCredentials(): void {
  const url = new URL(window.location.href)
  let scrubbed = false
  for (const key of URL_CREDENTIAL_PARAMS) {
    const value = url.searchParams.get(key)
    if (value !== null) {
      retainedUrlCredentials.set(key, value)
      url.searchParams.delete(key)
      scrubbed = true
    }
  }
  if (scrubbed) {
    window.history.replaceState(window.history.state, '', url.toString())
    debug('Removed credential parameters from the address bar')
  }
}

// Test helper: forget credentials retained from a previous URL
export function resetRetainedUrlCredentials(): void {
  retainedUrlCredentials = new URLSearchParams()
}

// Initialize URL parameters reactively
export function initializeUrlParams() {
  setUrlParams(readUrlParams())

  // Listen for URL changes
  const handleUrlChange = () => {
    setUrlParams(readUrlParams())
  }

  window.addEventListener('popstate', handleUrlChange)
  return () => window.removeEventListener('popstate', handleUrlChange)
}

// Computed config with URL parameter overrides
export const configWithUrlOverrides = () => {
  const baseConfig = config()
  const params = urlParams()

  const urlOverrides: Partial<WebSSH2Config> = {}
  const allowedForOverrides = coerceAuthMethods(baseConfig.allowedAuthMethods)
  const passwordAllowed = allowedForOverrides.includes('password')
  const publicKeyAllowed = allowedForOverrides.includes('publickey')

  // SSH parameters from URL
  const host = params.get('host')
  const port = params.get('port')
  const username = params.get('username')
  const password = params.get('password')
  const privateKey = params.get('privateKey')
  const passphrase = params.get('passphrase')
  const sshterm = params.get('sshterm')

  const parsedPort =
    port != null && port !== '' ? Number.parseInt(port, 10) : Number.NaN
  const sanitizedPort = Number.isNaN(parsedPort) ? 22 : parsedPort

  const passwordTrimmed = typeof password === 'string' ? password.trim() : ''
  const privateKeyTrimmed =
    typeof privateKey === 'string' ? privateKey.trim() : ''

  if (
    (host != null && host !== '') ||
    (port != null && port !== '') ||
    (username != null && username !== '') ||
    (passwordAllowed && passwordTrimmed !== '') ||
    (publicKeyAllowed && privateKeyTrimmed !== '') ||
    (publicKeyAllowed && passphrase != null && passphrase !== '') ||
    (sshterm != null && sshterm !== '')
  ) {
    const sshOverrides: WebSSH2Config['ssh'] = {
      host: host != null && host !== '' ? host : null,
      port: sanitizedPort,
      username: username != null && username !== '' ? username : null,
      password: passwordAllowed && passwordTrimmed ? passwordTrimmed : null,
      sshterm: sshterm != null && sshterm !== '' ? sshterm : 'xterm-color'
    }

    if (!passwordAllowed && passwordTrimmed) {
      debug('Ignoring password from URL: method disabled by server policy')
    }

    if (publicKeyAllowed && privateKeyTrimmed) {
      sshOverrides.privateKey = privateKeyTrimmed
      if (passphrase != null && passphrase !== '') {
        sshOverrides.passphrase = passphrase
      }
    } else if (privateKeyTrimmed) {
      debug('Ignoring private key from URL: method disabled by server policy')
    }

    urlOverrides.ssh = sshOverrides
  }

  const hasAllowedPassword = passwordAllowed && passwordTrimmed.length > 0
  const hasAllowedPrivateKey = publicKeyAllowed && privateKeyTrimmed.length > 0

  if (
    host != null &&
    host !== '' &&
    (hasAllowedPassword || hasAllowedPrivateKey)
  ) {
    urlOverrides.autoConnect = true
    debug('Auto-connect enabled: host and allowed credentials provided via URL')
  } else if (
    host != null &&
    host !== '' &&
    (password == null || password === '') &&
    (privateKey == null || privateKey === '')
  ) {
    debug(
      'Auto-connect disabled: host provided but missing credentials (password or privateKey)'
    )
  } else if (
    host != null &&
    host !== '' &&
    ((password != null && password !== '') ||
      (privateKey != null && privateKey !== ''))
  ) {
    debug(
      'Auto-connect disabled: credentials provided but blocked by server policy',
      {
        passwordProvided: password != null && password !== '',
        privateKeyProvided: privateKey != null && privateKey !== ''
      }
    )
  }

  const mergedConfig = mergeDeep(baseConfig, urlOverrides) as WebSSH2Config
  const baseAuthPayload: Partial<ClientAuthenticatePayload> = {}

  if (mergedConfig.ssh.host != null && mergedConfig.ssh.host !== '') {
    baseAuthPayload.host = mergedConfig.ssh.host
  }
  if (typeof mergedConfig.ssh.port === 'number') {
    baseAuthPayload.port = mergedConfig.ssh.port
  }
  if (mergedConfig.ssh.username != null && mergedConfig.ssh.username !== '') {
    baseAuthPayload.username = mergedConfig.ssh.username
  }
  if (mergedConfig.ssh.password != null && mergedConfig.ssh.password !== '') {
    baseAuthPayload.password = mergedConfig.ssh.password
  }
  if (
    mergedConfig.ssh.privateKey != null &&
    mergedConfig.ssh.privateKey !== ''
  ) {
    baseAuthPayload.privateKey = mergedConfig.ssh.privateKey
  }
  if (
    mergedConfig.ssh.passphrase != null &&
    mergedConfig.ssh.passphrase !== ''
  ) {
    baseAuthPayload.passphrase = mergedConfig.ssh.passphrase
  }

  const sanitizedMergedAuth = sanitizeClientAuthPayload(baseAuthPayload)

  mergedConfig.ssh = {
    ...mergedConfig.ssh,
    password: sanitizedMergedAuth.password ?? null,
    privateKey: sanitizedMergedAuth.privateKey ?? '',
    passphrase: sanitizedMergedAuth.passphrase ?? ''
  }

  if (
    urlOverrides.autoConnect === true &&
    (sanitizedMergedAuth.password == null ||
      sanitizedMergedAuth.password === '') &&
    (sanitizedMergedAuth.privateKey == null ||
      sanitizedMergedAuth.privateKey === '')
  ) {
    debug(
      'Auto-connect disabled: sanitized credentials removed disallowed values'
    )
    mergedConfig.autoConnect = false
  }

  debug('Config with URL overrides:', mergedConfig)
  return mergedConfig
}

// Initialize configuration from the injected JSON config block and URL
export function initializeConfig() {
  const rawWindowConfig: unknown = readInjectedConfig()
  const windowConfig: Record<string, unknown> = isObject(rawWindowConfig)
    ? rawWindowConfig
    : {}
  const initialConfig = mergeDeep(defaultConfig, windowConfig) as WebSSH2Config

  const sanitizedConfig: WebSSH2Config = {
    ...initialConfig,
    allowedAuthMethods: coerceAuthMethods(initialConfig.allowedAuthMethods),
    theming: { enabled: false }
  }

  // theming is a discriminated union — replace, do not merge
  if (
    isObject(windowConfig) &&
    'theming' in windowConfig &&
    windowConfig['theming'] !== undefined
  ) {
    const candidate = windowConfig['theming']
    if (
      isObject(candidate) &&
      (candidate['enabled'] === true || candidate['enabled'] === false)
    ) {
      sanitizedConfig.theming = candidate as unknown as ClientThemingConfig
    }
  }

  setConfig(sanitizedConfig)
  debug('Config initialized:', sanitizedConfig)

  scrubUrlCredentials()
  setUrlParams(readUrlParams())

  return configWithUrlOverrides()
}

// Reactive credentials getter
export const credentials = createRoot(() =>
  createMemo(() => {
    const cfg = configWithUrlOverrides()
    const _params = urlParams()

    const portValue = cfg.ssh?.port || 22
    let port =
      typeof portValue === 'number'
        ? portValue
        : Number.parseInt(String(portValue), 10)
    if (Number.isNaN(port) || port < 1 || port > 65535) {
      debug(`Invalid port value: ${portValue}, defaulting to 22`)
      port = 22
    }

    return {
      host: cfg.ssh?.host ?? '',
      port,
      username: cfg.ssh?.username ?? '',
      password: cfg.ssh?.password ?? '',
      privateKey: cfg.ssh?.privateKey ?? '',
      passphrase: cfg.ssh?.passphrase ?? '',
      term: cfg.ssh?.sshterm || 'xterm-color'
    }
  })
)
