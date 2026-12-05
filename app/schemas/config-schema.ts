// app/schemas/config-schema.ts
// Zod schema for configuration validation

import { z } from 'zod'
import { LOG_EVENT_NAMES } from '../logging/event-catalog.js'
import { isValidTrustProxyEntry } from '../config/trust-proxy.js'
import { normalizeAllowedPostOrigin } from '../security/post-origin.js'

/**
 * IPv4 validation function
 * Validates IPv4 addresses without regex for security
 */
function isValidIPv4(ip: string): boolean {
  const parts = ip.split('.')
  if (parts.length !== 4) {
    return false
  }

  for (const part of parts) {
    const num = Number.parseInt(part, 10)
    if (Number.isNaN(num) || num < 0 || num > 255) {
      return false
    }
    if (part.length > 1 && part.startsWith('0')) {
      return false // no leading zeros
    }
  }
  return true
}

/**
 * SSH algorithms schema
 */
const AlgorithmsSchema = z.object({
  cipher: z.array(z.string()),
  compress: z.array(z.string()),
  hmac: z.array(z.string()),
  kex: z.array(z.string()),
  serverHostKey: z.array(z.string())
})

/**
 * SFTP configuration schema
 */
const SftpSchema = z.object({
  backend: z.enum(['sftp', 'shell']),
  enabled: z.boolean(),
  maxFileSize: z.number().int().positive(),
  transferRateLimitBytesPerSec: z.number().int().nonnegative(),
  chunkSize: z.number().int().positive(),
  maxConcurrentTransfers: z.number().int().positive(),
  maxConcurrentOperations: z.number().int().positive().optional(),
  allowedPaths: z.array(z.string()).nullable(),
  blockedExtensions: z.array(z.string()),
  timeout: z.number().int().positive()
})

/**
 * Listen configuration schema
 */
const ListenSchema = z.object({
  ip: z.string().refine(isValidIPv4, { message: 'Invalid IPv4 address' }),
  port: z.number().int().min(1).max(65535)
})

const TRUST_PROXY_TYPE_MESSAGE =
  'trustProxy must be true, false, a hop count (non-negative integer), ' +
  'or a list of proxy IP addresses / CIDR ranges'

/**
 * http.trustProxy schema: the Express `trust proxy` forms that are safe to
 * express in config (no functions, no free-form strings)
 */
const TrustProxySchema = z.union(
  [
    z.boolean(),
    z.number()
      .int({ error: TRUST_PROXY_TYPE_MESSAGE })
      .nonnegative({ error: TRUST_PROXY_TYPE_MESSAGE }),
    z.array(
      z.string().refine(isValidTrustProxyEntry, {
        error: (issue) =>
          `Invalid trustProxy entry "${String(issue.input)}": expected an IP address, ` +
          'a CIDR range (prefix 1-32 for IPv4, 1-128 for IPv6), ' +
          'or one of loopback, linklocal, uniquelocal'
      })
    )
  ],
  { error: TRUST_PROXY_TYPE_MESSAGE }
)

/**
 * One `http.allowedPostOrigins` entry: a bare http/https origin, stored in
 * canonical form. Bad entries fail startup with the entry named.
 */
const AllowedPostOriginSchema = z.string().transform((entry, ctx) => {
  const normalized = normalizeAllowedPostOrigin(entry)
  if (normalized.ok) {
    return normalized.value
  }
  ctx.addIssue({ code: 'custom', message: normalized.error })
  return z.NEVER
})

/**
 * HTTP configuration schema
 */
const HttpSchema = z.object({
  origins: z.array(z.string()),
  allowedPostOrigins: z.array(AllowedPostOriginSchema).optional(),
  trustProxy: TrustProxySchema.optional()
})

/**
 * User credentials schema
 */
const UserSchema = z.object({
  name: z.string().nullable(),
  password: z.string().nullable(),
  privateKey: z.string().nullable(),
  passphrase: z.string().nullable()
})

/**
 * Host key verification server store schema
 */
const HostKeyServerStoreSchema = z.object({
  enabled: z.boolean(),
  dbPath: z.string()
})

/**
 * Host key verification client store schema
 */
const HostKeyClientStoreSchema = z.object({
  enabled: z.boolean()
})

/**
 * Host key verification configuration schema
 */
const HostKeyVerificationSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['server', 'client', 'hybrid']),
  unknownKeyAction: z.enum(['prompt', 'alert', 'reject']),
  serverStore: HostKeyServerStoreSchema,
  clientStore: HostKeyClientStoreSchema
})

/**
 * Algorithm audit schema (ssh.algorithmAudit); values arrive already parsed
 * by app/config/algorithm-audit.ts
 */
const AlgorithmAuditSchema = z.object({
  enabled: z.boolean(),
  profile: z.object({
    name: z.string(),
    kex: z.array(z.string()),
    serverHostKey: z.array(z.string()),
    cipher: z.array(z.string()),
    mac: z.array(z.string())
  }).optional()
})

/**
 * SSH configuration schema
 */
const SSHSchema = z.object({
  host: z.string().nullable(),
  port: z.number().int().min(1).max(65535),
  localAddress: z.string().optional(),
  localPort: z.number().int().min(1).max(65535).optional(),
  term: z.string(),
  readyTimeout: z.number().int().positive(),
  keepaliveInterval: z.number().int().positive(),
  keepaliveCountMax: z.number().int().positive(),
  allowedSubnets: z.array(z.string()).optional(),
  basicAuthAllowedHosts: z.array(z.string()).optional(),
  alwaysSendKeyboardInteractivePrompts: z.boolean(),
  disableInteractiveAuth: z.boolean(),
  algorithms: AlgorithmsSchema,
  envAllowlist: z.array(z.string()).optional(),
  allowedAuthMethods: z.array(z.string()).optional(),
  maxExecOutputBytes: z.number().int().positive().optional(),
  outputRateLimitBytesPerSec: z.number().int().nonnegative().optional(),
  socketHighWaterMark: z.number().int().positive().optional(),
  maxQueuedInputBytes: z.number().int().positive().optional(),
  maxConcurrentExecs: z.number().int().positive().optional(),
  maxTotalExecOutputBytes: z.number().int().positive().optional(),
  maxTotalQueuedInputBytes: z.number().int().positive().optional(),
  maxTotalQueuedOutputBytes: z.number().int().positive().optional(),
  memoryHighWaterPercent: z.number().min(1).max(100).optional(),
  memoryLowWaterPercent: z.number().min(1).max(100).optional(),
  maxSocketsPerClient: z.number().int().positive().optional(),
  maxTotalSockets: z.number().int().positive().optional(),
  maxPreLoginMessageBytes: z.number().int().min(1024).optional(),
  maxPreLoginSockets: z.number().int().nonnegative().optional(),
  maxSessions: z.number().int().nonnegative().optional(),
  sessionReserveBytes: z.number().int().min(64 * 1024).optional(),
  maxSessionsPerClient: z.number().int().nonnegative().optional(),
  sftp: SftpSchema.optional(),
  hostKeyVerification: HostKeyVerificationSchema,
  algorithmAudit: AlgorithmAuditSchema.optional()
})

/**
 * Header configuration schema
 */
const HeaderSchema = z.object({
  text: z.string().nullable(),
  background: z.string().nullable()
})

/**
 * Theme colors schema
 */
const ThemeColorsSchema = z.object({
  background: z.string().optional(),
  foreground: z.string().optional(),
  cursor: z.string().optional(),
  cursorAccent: z.string().optional(),
  selectionBackground: z.string().optional(),
  selectionForeground: z.string().optional(),
  selectionInactiveBackground: z.string().optional(),
  black: z.string().optional(),
  red: z.string().optional(),
  green: z.string().optional(),
  yellow: z.string().optional(),
  blue: z.string().optional(),
  magenta: z.string().optional(),
  cyan: z.string().optional(),
  white: z.string().optional(),
  brightBlack: z.string().optional(),
  brightRed: z.string().optional(),
  brightGreen: z.string().optional(),
  brightYellow: z.string().optional(),
  brightBlue: z.string().optional(),
  brightMagenta: z.string().optional(),
  brightCyan: z.string().optional(),
  brightWhite: z.string().optional()
})

/**
 * Additional theme schema
 */
const AdditionalThemeSchema = z.object({
  name: z.string(),
  colors: ThemeColorsSchema,
  license: z.string().optional(),
  source: z.string().optional()
})

/**
 * Theming configuration schema
 */
const ThemingSchema = z.object({
  enabled: z.boolean(),
  allowCustom: z.boolean(),
  themes: z.array(z.string()).nullable(),
  additionalThemes: z.array(AdditionalThemeSchema),
  defaultTheme: z.string(),
  headerBackground: z.enum(['independent', 'followTerminal', 'locked'])
}).optional()

/**
 * Terminal configuration schema
 */
const OptionsTerminalSchema = z
  .object({
    shiftEnterNewline: z.boolean()
  })
  .optional()

/**
 * Options configuration schema
 */
const OptionsSchema = z.object({
  challengeButton: z.boolean(),
  autoLog: z.boolean(),
  allowReauth: z.boolean(),
  allowReconnect: z.boolean(),
  allowReplay: z.boolean(),
  replayCRLF: z.boolean().optional(),
  transport: z.array(z.enum(['websocket', 'polling'])).nonempty().optional(),
  terminal: OptionsTerminalSchema,
  connectionInfo: z.boolean().optional(),
  theming: ThemingSchema
})

/**
 * Session configuration schema
 */
const SessionSchema = z.object({
  secret: z.string().min(1, 'Session secret is required'),
  name: z.string(),
  sessionTimeout: z.number().int().positive().optional(),
  maxHistorySize: z.number().int().positive().optional()
})

/**
 * SSO header mapping schema
 */
const SsoHeaderMappingSchema = z.object({
  username: z.string(),
  password: z.string(),
  session: z.string(),
  sessionId: z.string().optional(),
  host: z.string().optional(),
  port: z.string().optional(),
  algorithm: z.string().optional()
})

/**
 * SSO configuration schema
 */
const SsoSchema = z.object({
  enabled: z.boolean(),
  csrfProtection: z.boolean(),
  trustedProxies: z.array(z.string()),
  headerMapping: SsoHeaderMappingSchema
})

/**
 * CSP (Content-Security-Policy) configuration schema
 */
const CspSchema = z.object({
  mode: z.enum(['off', 'report-only', 'enforce']),
  reportUri: z
    .string()
    .transform((uri) => {
      const trimmed = uri.trim()
      if (trimmed === '') {
        return '/ssh/csp-report'
      }
      return trimmed.length > 1 && trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
    }),
  connectSrc: z.array(z.string()),
  frameAncestors: z.array(z.string()),
})

/**
 * Terminal configuration schema (optional)
 */
const TerminalSchema = z.object({
  rows: z.number().int().positive().optional(),
  cols: z.number().int().positive().optional(),
  term: z.string().optional()
}).optional()

/**
 * Log level schema shared across logging configuration elements
 */
const LogLevelSchema = z.enum(['debug', 'info', 'warn', 'error'])

const LOG_EVENT_NAME_SET = new Set<string>(LOG_EVENT_NAMES as readonly string[])

/**
 * Validate logging event target identifiers
 */
const LoggingEventTargetSchema = z.string().refine(
  (value) => value === '*' || LOG_EVENT_NAME_SET.has(value),
  { message: 'Invalid logging event target' }
)

/**
 * Logging sampling rule schema
 */
const LoggingSamplingRuleSchema = z.object({
  target: LoggingEventTargetSchema,
  sampleRate: z.number().min(0).max(1)
})

/**
 * Logging sampling configuration schema
 */
const LoggingSamplingConfigSchema = z.object({
  defaultSampleRate: z.number().min(0).max(1).optional(),
  rules: z.array(LoggingSamplingRuleSchema).optional()
})

/**
 * Logging rate limit rule schema
 */
const LoggingRateLimitRuleSchema = z.object({
  target: LoggingEventTargetSchema,
  limit: z.number().int().min(0),
  intervalMs: z.number().int().positive(),
  burst: z.number().int().min(0).optional()
})

/**
 * Logging rate limit configuration schema
 */
const LoggingRateLimitConfigSchema = z.object({
  rules: z.array(LoggingRateLimitRuleSchema).optional()
})

/**
 * Logging controls configuration schema
 */
const LoggingControlsSchema = z.object({
  sampling: LoggingSamplingConfigSchema.optional(),
  rateLimit: LoggingRateLimitConfigSchema.optional()
})

const LoggingStdoutSchema = z.object({
  enabled: z.boolean(),
  minimumLevel: LogLevelSchema.optional()
})

const LoggingSyslogTlsSchema = z.object({
  enabled: z.boolean(),
  caFile: z.string().optional(),
  certFile: z.string().optional(),
  keyFile: z.string().optional(),
  rejectUnauthorized: z.boolean().optional()
})

const LoggingSyslogSchema = z.object({
  enabled: z.boolean(),
  host: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  appName: z.string().optional(),
  enterpriseId: z.number().int().positive().optional(),
  bufferSize: z.number().int().positive().optional(),
  flushIntervalMs: z.number().int().positive().optional(),
  includeJson: z.boolean().optional(),
  tls: LoggingSyslogTlsSchema.optional()
})

/**
 * Logging configuration schema (optional)
 */
const LoggingSchema = z
  .object({
    namespace: z.string().optional(),
    minimumLevel: LogLevelSchema.optional(),
    controls: LoggingControlsSchema.optional(),
    stdout: LoggingStdoutSchema.optional(),
    syslog: LoggingSyslogSchema.optional()
  })
  .optional()

/**
 * Telnet authentication configuration schema
 */
const TelnetAuthSchema = z.object({
  loginPrompt: z.string(),
  passwordPrompt: z.string(),
  failurePattern: z.string(),
  expectTimeout: z.number().int().positive()
})

/**
 * Telnet configuration schema (optional)
 */
const TelnetSchema = z
  .object({
    enabled: z.boolean(),
    defaultPort: z.number().int().min(1).max(65535),
    timeout: z.number().int().positive(),
    term: z.string(),
    auth: TelnetAuthSchema,
    allowedSubnets: z.array(z.string())
  })
  .optional()

/**
 * Name resolution limits schema (optional)
 */
const DnsSchema = z
  .object({
    timeoutMs: z.number().int().min(100).max(120_000),
    attemptTimeoutMs: z.number().int().min(100).max(60_000),
    tries: z.number().int().min(1).max(10),
    maxPerClient: z.number().int().min(1).max(1000),
    maxInFlight: z.number().int().min(1).max(10_000),
    fallbackMaxInFlight: z.number().int().min(1).max(64)
  })
  .optional()

/**
 * Main configuration schema
 */
export const ConfigSchema = z.object({
  listen: ListenSchema,
  http: HttpSchema,
  user: UserSchema,
  ssh: SSHSchema,
  header: HeaderSchema,
  options: OptionsSchema,
  session: SessionSchema,
  sso: SsoSchema,
  csp: CspSchema,
  telnet: TelnetSchema,
  dns: DnsSchema,
  terminal: TerminalSchema,
  logging: LoggingSchema,
  allowedSubnets: z.array(z.string()).optional(),
  safeShutdownDuration: z.number().int().positive().optional()
})

/**
 * Inferred Config type from the schema
 * This replaces the need for a separate Config interface
 */
export type ConfigFromSchema = z.infer<typeof ConfigSchema>

/**
 * Partial config for merging with defaults
 */
export type PartialConfig = z.input<typeof ConfigSchema>
