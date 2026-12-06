import type { ITheme } from '@xterm/xterm'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export type SSHAuthMethod = 'password' | 'keyboard-interactive' | 'publickey'

export type ProtocolType = 'ssh' | 'telnet'

export interface ClientThemingDisabled {
  enabled: false
}

export interface ClientThemingEnabled {
  enabled: true
  allowCustom: boolean
  themes: string[] | null
  additionalThemes: {
    name: string
    colors: Record<string, string>
    license?: string
    source?: string
  }[]
  defaultTheme: string
  headerBackground: 'independent' | 'followTerminal' | 'locked'
}

export type ClientThemingConfig = ClientThemingDisabled | ClientThemingEnabled

export interface KeyboardCaptureSettings {
  captureEscape: boolean
  captureCtrlB: boolean
  customCaptureKeys: string[]
}

export interface PromptSoundSettings {
  enabled: boolean
  severities: {
    info: boolean
    warning: boolean
    error: boolean
    success: boolean
  }
}

export interface TerminalSettings {
  cursorBlink: boolean
  scrollback: number
  tabStopWidth: number
  bellStyle: 'sound' | 'none'
  fontSize: number
  fontFamily: string
  letterSpacing: number
  lineHeight: number
  logLevel: LogLevel
  clipboardAutoSelectToCopy: boolean
  clipboardEnableMiddleClickPaste: boolean
  clipboardEnableKeyboardShortcuts: boolean
  keyboardCapture: KeyboardCaptureSettings
  /** Remap Shift+Enter to ESC+CR (newline in Claude Code-style TUIs) */
  shiftEnterNewline: boolean
  promptSounds: PromptSoundSettings
  themeName?: string
  customTheme?: ITheme | null
}

export interface WebSocketConfig {
  url: string | null
  path: string
  /** Gateway-forced Socket.IO transport order (#131); omitted = client default */
  transports?: string[]
  /** Extra hosts (host[:port]) socket.url may point at besides the page host */
  allowedHosts?: string[]
  /** Per-session handshake token, sent back in the Socket.IO auth payload */
  token?: string
  /**
   * false when the page was served without the session's stored login;
   * sent back in the auth payload so the socket asks for credentials
   */
  storedLogin?: false
}

export interface SSHConfigInput {
  host: string | null
  port: number
  username: string | null
  password: string | null
  sshterm: string
  privateKey?: string
  passphrase?: string
}

export interface HeaderConfig {
  text: string | null
  background: string
}

/**
 * Connection mode determines which fields are editable in the login modal.
 * - 'full': All fields (host, port, username, password) are editable
 * - 'host-locked': Host/port are fixed from URL, only credentials are editable
 */
export type ConnectionMode = 'full' | 'host-locked'

export interface WebSSH2Config {
  socket: WebSocketConfig
  ssh: SSHConfigInput
  allowedAuthMethods?: SSHAuthMethod[]
  terminal: TerminalSettings
  header: HeaderConfig
  autoConnect: boolean
  logLevel: LogLevel
  /** Connection mode: 'full' allows editing host/port, 'host-locked' restricts to credentials only */
  connectionMode?: ConnectionMode
  /** Host that cannot be changed (when connectionMode is 'host-locked') */
  lockedHost?: string
  /** Port that cannot be changed (when connectionMode is 'host-locked') */
  lockedPort?: number
  /** Connection protocol: 'ssh' (default) or 'telnet' */
  protocol?: ProtocolType
  theming?: ClientThemingConfig
  /** Present (true) only when the server enables options.connectionInfo */
  connectionInfo?: boolean
}
