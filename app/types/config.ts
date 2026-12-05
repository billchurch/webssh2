// app/types/config.ts
// Configuration type definitions

import type { LogLevel } from '../logging/levels.js'
import type { LogEventName } from '../logging/event-catalog.js'
import type { AuthMethod } from './branded.js'
import type { Result } from './result.js'

/**
 * SSH algorithms configuration
 */
export interface AlgorithmsConfig {
  cipher: string[]
  compress: string[]
  hmac: string[]
  kex: string[]
  serverHostKey: string[]
}

/**
 * Host key verification server store configuration
 */
export interface HostKeyServerStoreConfig {
  enabled: boolean
  dbPath: string
}

/**
 * Host key verification client store configuration
 */
export interface HostKeyClientStoreConfig {
  enabled: boolean
}

/**
 * Host key verification configuration
 */
export interface HostKeyVerificationConfig {
  enabled: boolean
  mode: 'server' | 'client' | 'hybrid'
  unknownKeyAction: 'prompt' | 'alert' | 'reject'
  serverStore: HostKeyServerStoreConfig
  clientStore: HostKeyClientStoreConfig
}

/**
 * SFTP backend type
 *
 * - 'sftp': Uses the SSH SFTP subsystem (default, requires server support)
 * - 'shell': Uses shell commands (ls, cat) via exec, for BusyBox/dropbear
 */
export type SftpBackend = 'sftp' | 'shell'

/**
 * SFTP configuration
 */
export interface SftpConfig {
  /** Backend for file operations: 'sftp' (default) or 'shell' (BusyBox) */
  backend: SftpBackend
  /** Whether SFTP file transfer is enabled */
  enabled: boolean
  /** Maximum file size in bytes for upload/download */
  maxFileSize: number
  /** Transfer rate limit in bytes per second (0 = unlimited) */
  transferRateLimitBytesPerSec: number
  /** Chunk size for transfers in bytes */
  chunkSize: number
  /** Maximum concurrent transfers per session */
  maxConcurrentTransfers: number
  /**
   * SFTP requests one socket may have running at once (listings, stat,
   * mkdir, delete, upload chunks, download starts)
   */
  maxConcurrentOperations?: number
  /** Paths that are allowed for SFTP operations (null = allow all) */
  allowedPaths: string[] | null
  /** File extensions that are blocked from upload */
  blockedExtensions: string[]
  /** Operation timeout in milliseconds */
  timeout: number
}

/**
 * The algorithms a negotiated set must fall within. An empty list leaves
 * that category unchecked. `name` is the preset name, or `custom` for an
 * explicit list.
 */
export interface AlgorithmAuditProfile {
  readonly name: string
  readonly kex: readonly string[]
  readonly serverHostKey: readonly string[]
  readonly cipher: readonly string[]
  readonly mac: readonly string[]
}

export interface AlgorithmAuditConfig {
  /** Log ssh_algorithms_negotiated on each SSH handshake */
  readonly enabled: boolean
  /** When set, a negotiated set outside it is logged at warn */
  readonly profile?: AlgorithmAuditProfile
}

/**
 * SSH configuration
 */
export interface SSHConfig {
  host: string | null
  port: number
  localAddress?: string
  localPort?: number
  term: string
  readyTimeout: number
  keepaliveInterval: number
  keepaliveCountMax: number
  allowedSubnets?: string[]
  /**
   * Targets (`host` or `host:port`) that HTTP Basic Auth credentials may
   * auto-connect to. Undefined (unset, the default; config load also maps an
   * empty or blank list here): ssh.host only, or any target when only
   * allowedSubnets is set. An array, even an empty one (every entry was
   * invalid), allows only its entries (app/auth/basic-auth-target.ts)
   */
  basicAuthAllowedHosts?: string[]
  alwaysSendKeyboardInteractivePrompts: boolean
  disableInteractiveAuth: boolean
  algorithms: AlgorithmsConfig
  envAllowlist?: string[]
  allowedAuthMethods: AuthMethod[]
  maxExecOutputBytes?: number
  outputRateLimitBytesPerSec?: number
  socketHighWaterMark?: number
  /**
   * Terminal input bytes a socket may have queued towards a peer that is not
   * reading; past it the socket is disconnected
   */
  maxQueuedInputBytes?: number
  /** Exec requests one socket may have running at once */
  maxConcurrentExecs?: number
  /**
   * Process-wide: exec output, shell-backend command output and SFTP
   * download read-ahead the gateway may hold at once
   */
  maxTotalExecOutputBytes?: number
  /** Process-wide: terminal input queued towards peers across all sockets */
  maxTotalQueuedInputBytes?: number
  /** Process-wide: output queued for browsers across all sockets */
  maxTotalQueuedOutputBytes?: number
  /**
   * Percent of the memory ceiling (V8 heap limit, or the cgroup limit when
   * closer) at which new sockets and logins are refused and the sockets
   * holding the most are shed
   */
  memoryHighWaterPercent?: number
  /** Percent of the ceiling below which shedding stops */
  memoryLowWaterPercent?: number
  /**
   * Open Socket.IO connections one client address (IPv6 /64, resolved with
   * http.trustProxy) may hold; more are refused at the handshake
   */
  maxSocketsPerClient?: number
  /** Open Socket.IO connections the gateway holds at most */
  maxTotalSockets?: number
  /**
   * Largest inbound Socket.IO message a connection may send before it has
   * logged in; past it the connection is closed
   */
  maxPreLoginMessageBytes?: number
  /**
   * Socket.IO connections that have not logged in, at most; 0 derives it
   * from the memory limit
   */
  maxPreLoginSockets?: number
  /**
   * Logged-in sessions (SSH or telnet) at once; 0 derives it from the
   * memory limit and sessionReserveBytes
   */
  maxSessions?: number
  /** What one session is assumed to hold at worst, for the derived maxSessions */
  sessionReserveBytes?: number
  /**
   * Logged-in sessions one client address may hold; 0 derives it as
   * max(8, ceil(maxSessions / 8))
   */
  maxSessionsPerClient?: number
  /** SFTP file transfer configuration */
  sftp?: SftpConfig
  /** Host key verification configuration */
  hostKeyVerification: HostKeyVerificationConfig
  /** Opt-in negotiated-algorithm logging and profile check */
  algorithmAudit?: AlgorithmAuditConfig
}

/**
 * Header configuration
 */
export interface HeaderConfig {
  text: string | null
  background: string | null
}

/** Validated xterm.js theme color palette (subset of xterm's ITheme exposed for opt-in theming) */
export interface ThemeColors {
  readonly background?: string
  readonly foreground?: string
  readonly cursor?: string
  readonly cursorAccent?: string
  readonly selectionBackground?: string
  readonly selectionForeground?: string
  readonly selectionInactiveBackground?: string
  readonly black?: string
  readonly red?: string
  readonly green?: string
  readonly yellow?: string
  readonly blue?: string
  readonly magenta?: string
  readonly cyan?: string
  readonly white?: string
  readonly brightBlack?: string
  readonly brightRed?: string
  readonly brightGreen?: string
  readonly brightYellow?: string
  readonly brightBlue?: string
  readonly brightMagenta?: string
  readonly brightCyan?: string
  readonly brightWhite?: string
}

/** Admin-defined theme injected via config or env var */
export interface AdditionalTheme {
  readonly name: string
  readonly colors: ThemeColors
  readonly license?: string
  readonly source?: string
}

/** Header background coupling mode for terminal theming */
export type ThemingHeaderBackground =
  | 'independent'
  | 'followTerminal'
  | 'locked'

/** Opt-in terminal theming configuration */
export interface ThemingConfig {
  readonly enabled: boolean
  readonly allowCustom: boolean
  readonly themes: readonly string[] | null
  readonly additionalThemes: readonly AdditionalTheme[]
  readonly defaultTheme: string
  readonly headerBackground: ThemingHeaderBackground
}

/** Opt-in client terminal behavior toggles delivered via config injection */
export interface OptionsTerminalConfig {
  readonly shiftEnterNewline: boolean
}

/**
 * Options configuration
 */
export interface OptionsConfig {
  challengeButton: boolean
  autoLog: boolean
  allowReauth: boolean
  allowReconnect: boolean
  allowReplay: boolean
  replayCRLF?: boolean
  /** Normalized Socket.IO transport order forced by the operator (#549) */
  transport?: string[]
  terminal?: OptionsTerminalConfig
  /** Send the negotiated kex, host key and cipher to the client (#679) */
  connectionInfo?: boolean
  theming?: ThemingConfig
}

/**
 * Session configuration
 */
export interface SessionConfig {
  secret: string
  name: string
  sessionTimeout?: number
  maxHistorySize?: number
}

/**
 * SSO configuration
 */
export interface SsoConfig {
  enabled: boolean
  csrfProtection: boolean
  trustedProxies: string[]
  headerMapping: {
    username: string
    password: string
    session: string
  }
}

/**
 * Terminal configuration
 */
export interface TerminalConfig {
  rows?: number
  cols?: number
  term?: string
}

/**
 * Logging controls configuration for runtime sampling and rate limits
 */
export interface LoggingControlsConfig {
  readonly sampling?: LoggingSamplingConfig
  readonly rateLimit?: LoggingRateLimitConfig
}

/**
 * Logging sampling configuration
 */
export interface LoggingSamplingConfig {
  readonly defaultSampleRate?: number
  readonly rules?: readonly LoggingSamplingRule[]
}

/**
 * Logging sampling rule entry
 */
export interface LoggingSamplingRule {
  readonly target: LoggingEventTarget
  readonly sampleRate: number
}

/**
 * Logging rate limit configuration
 */
export interface LoggingRateLimitConfig {
  readonly rules?: readonly LoggingRateLimitRule[]
}

/**
 * Logging rate limit rule entry
 */
export interface LoggingRateLimitRule {
  readonly target: LoggingEventTarget
  readonly limit: number
  readonly intervalMs: number
  readonly burst?: number
}

/**
 * Supported logging event target identifiers
 */
export type LoggingEventTarget = '*' | LogEventName

export interface LoggingStdoutConfig {
  readonly enabled: boolean
  readonly minimumLevel?: LogLevel
}

export interface LoggingSyslogTlsConfig {
  readonly enabled: boolean
  readonly caFile?: string
  readonly certFile?: string
  readonly keyFile?: string
  readonly rejectUnauthorized?: boolean
}

export interface LoggingSyslogConfig {
  readonly enabled: boolean
  readonly host?: string
  readonly port?: number
  readonly appName?: string
  readonly enterpriseId?: number
  readonly bufferSize?: number
  readonly flushIntervalMs?: number
  readonly includeJson?: boolean
  readonly tls?: LoggingSyslogTlsConfig
}

/**
 * Logging configuration
 */
export interface LoggingConfig {
  readonly namespace?: string
  readonly minimumLevel?: LogLevel
  readonly controls?: LoggingControlsConfig
  readonly stdout?: LoggingStdoutConfig
  readonly syslog?: LoggingSyslogConfig
}

/**
 * Telnet authentication pattern configuration
 */
export interface TelnetAuthConfig {
  loginPrompt: string
  passwordPrompt: string
  failurePattern: string
  expectTimeout: number
}

export type CspMode = 'off' | 'report-only' | 'enforce'

export interface CspConfig {
  /** Delivery mode for the Content-Security-Policy. */
  mode: CspMode
  /** Path/URL the violation-report directive points at. */
  reportUri: string
  /** Extra connect-src sources appended to the derived defaults. */
  connectSrc: string[]
  /** frame-ancestors policy: ['none'] | ['self'] | explicit origin list. */
  frameAncestors: string[]
}

/**
 * Limits on resolving the host names of login targets
 * (app/ssh/bounded-resolver.ts)
 */
export interface DnsConfig {
  /** Longest wait for one name, in ms */
  timeoutMs: number
  /** c-ares timeout of one query attempt, in ms */
  attemptTimeoutMs: number
  /** c-ares attempts per name server */
  tries: number
  /** Names one client (IPv4 address or IPv6 /64) may resolve at once */
  maxPerClient: number
  /** Names all clients together may resolve at once */
  maxInFlight: number
  /**
   * System resolver (getaddrinfo) lookups at once, for short names,
   * localhost and names DNS does not know; at most half of libuv's pool
   */
  fallbackMaxInFlight: number
}

/**
 * Telnet protocol configuration
 */
export interface TelnetConfig {
  enabled: boolean
  defaultPort: number
  timeout: number
  term: string
  auth: TelnetAuthConfig
  allowedSubnets: string[]
}

/**
 * Value of http.trustProxy, passed to Express's `trust proxy` setting:
 * trust every hop (boolean), a number of hops, or a list of proxy
 * addresses, CIDR ranges and named ranges (loopback, linklocal, uniquelocal).
 */
export type TrustProxySetting = boolean | number | string[]

/**
 * HTTP configuration
 */
export interface HttpConfig {
  origins: string[]
  /** Origins allowed to POST credentials cross-site (see SECURITY.md, #580) */
  allowedPostOrigins?: string[]
  /** Unset by default: X-Forwarded-* headers are ignored. */
  trustProxy?: TrustProxySetting
}

/**
 * Main configuration interface
 */
export interface Config {
  listen: { ip: string; port: number }
  http: HttpConfig
  user: {
    name: string | null
    password: string | null
    privateKey: string | null
    passphrase: string | null
  }
  ssh: SSHConfig
  header: HeaderConfig
  options: OptionsConfig
  session: SessionConfig
  sso: SsoConfig
  csp: CspConfig
  telnet?: TelnetConfig
  dns?: DnsConfig
  terminal?: TerminalConfig
  logging?: LoggingConfig
  allowedSubnets?: string[]
  safeShutdownDuration?: number
  getCorsConfig?: () => { origin: string[]; methods: string[]; credentials: boolean }
}

/**
 * Configuration validation error
 */
export interface ConfigValidationError {
  readonly path: string
  readonly message: string
  readonly value?: unknown
  readonly expected?: string
}

/**
 * Configuration validation result
 */
export type ConfigValidationResult = Result<Config, ConfigValidationError[]>
