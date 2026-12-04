// app/config/default-config.ts
// Shared default configuration object

import crypto from 'node:crypto'
import type {
  Config,
  HostKeyVerificationConfig,
  LoggingConfig,
  LoggingControlsConfig,
  LoggingSamplingConfig,
  LoggingRateLimitConfig,
  LoggingStdoutConfig,
  LoggingSyslogConfig,
  LoggingSyslogTlsConfig,
  SftpConfig,
  TelnetConfig,
  ThemingConfig
} from '../types/config.js'
import { DEFAULT_AUTH_METHODS, DEFAULTS, STREAM_LIMITS, TELNET_DEFAULTS } from '../constants/index.js'
import { SFTP_DEFAULTS } from '../constants/sftp.js'
import { createAuthMethod } from '../types/branded.js'

/**
 * Default SFTP configuration
 */
export const DEFAULT_SFTP_CONFIG: SftpConfig = {
  backend: SFTP_DEFAULTS.BACKEND,
  enabled: SFTP_DEFAULTS.ENABLED,
  maxFileSize: SFTP_DEFAULTS.MAX_FILE_SIZE,
  transferRateLimitBytesPerSec: SFTP_DEFAULTS.TRANSFER_RATE_LIMIT_BYTES_PER_SEC,
  chunkSize: SFTP_DEFAULTS.CHUNK_SIZE,
  maxConcurrentTransfers: SFTP_DEFAULTS.MAX_CONCURRENT_TRANSFERS,
  allowedPaths: null,
  blockedExtensions: [],
  timeout: SFTP_DEFAULTS.TIMEOUT,
}

/**
 * Default SSH algorithms configuration
 */
export const DEFAULT_SSH_ALGORITHMS: Config['ssh']['algorithms'] = {
  cipher: [
    'chacha20-poly1305@openssh.com',
    'aes128-gcm',
    'aes128-gcm@openssh.com',
    'aes256-gcm',
    'aes256-gcm@openssh.com',
    'aes128-ctr',
    'aes192-ctr',
    'aes256-ctr',
    'aes256-cbc',
  ],
  compress: ['none', 'zlib@openssh.com', 'zlib'],
  hmac: [
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha1-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
    'hmac-sha1',
  ],
  kex: [
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group14-sha256',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group14-sha1',
  ],
  serverHostKey: [
    'ssh-ed25519',
    'rsa-sha2-512',
    'rsa-sha2-256',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp384',
    'ecdsa-sha2-nistp521',
    'ssh-rsa',
  ],
}

/**
 * Default theming configuration (disabled).
 * Opt-in: enabled=false means no behavior change on upgrade.
 */
export const DEFAULT_THEMING_CONFIG: ThemingConfig = {
  enabled: false,
  allowCustom: true,
  themes: null,
  additionalThemes: [],
  defaultTheme: 'Default',
  headerBackground: 'independent'
}

/**
 * Base default configuration (without session secret)
 */
export const DEFAULT_CONFIG_BASE: Omit<Config, 'session'> & { session: Omit<Config['session'], 'secret'> } = {
  listen: { ip: '0.0.0.0', port: DEFAULTS.LISTEN_PORT },
  http: { origins: ['*:*'] },
  user: { name: null, password: null, privateKey: null, passphrase: null },
  ssh: {
    host: null,
    port: DEFAULTS.SSH_PORT,
    term: DEFAULTS.SSH_TERM,
    readyTimeout: DEFAULTS.SSH_READY_TIMEOUT_MS,
    keepaliveInterval: DEFAULTS.SSH_KEEPALIVE_INTERVAL_MS,
    keepaliveCountMax: DEFAULTS.SSH_KEEPALIVE_COUNT_MAX,
    allowedSubnets: [],
    alwaysSendKeyboardInteractivePrompts: false,
    disableInteractiveAuth: false,
    algorithms: DEFAULT_SSH_ALGORITHMS,
    allowedAuthMethods: DEFAULT_AUTH_METHODS.map(createAuthMethod),
    maxExecOutputBytes: STREAM_LIMITS.MAX_EXEC_OUTPUT_BYTES,
    outputRateLimitBytesPerSec: STREAM_LIMITS.OUTPUT_RATE_LIMIT_BYTES_PER_SEC,
    socketHighWaterMark: STREAM_LIMITS.SOCKET_HIGH_WATER_MARK,
    sftp: DEFAULT_SFTP_CONFIG,
    hostKeyVerification: {
      enabled: false,
      mode: 'hybrid' as const,
      unknownKeyAction: 'prompt' as const,
      serverStore: {
        enabled: true,
        dbPath: '/data/hostkeys.db',
      },
      clientStore: {
        enabled: true,
      },
    },
    algorithmAudit: { enabled: false },
  },
  header: { text: null, background: null },
  options: {
    challengeButton: true,
    autoLog: false,
    allowReauth: true,
    allowReconnect: true,
    allowReplay: true,
    replayCRLF: false,
    terminal: { shiftEnterNewline: false },
    connectionInfo: false,
    theming: DEFAULT_THEMING_CONFIG,
  },
  session: {
    name: DEFAULTS.SESSION_COOKIE_NAME,
  },
  sso: {
    enabled: false,
    csrfProtection: false,
    trustedProxies: [],
    headerMapping: {
      username: DEFAULTS.SSO_HEADERS.USERNAME,
      password: DEFAULTS.SSO_HEADERS.PASSWORD,
      session: DEFAULTS.SSO_HEADERS.SESSION,
    },
  },
  csp: {
    mode: 'report-only',
    reportUri: '/ssh/csp-report',
    connectSrc: [],
    frameAncestors: ['none'],
  },
  logging: {
    namespace: 'webssh2:app',
    minimumLevel: 'info',
    stdout: {
      enabled: true
    },
    controls: {
      rateLimit: {
        rules: [{ target: 'csp_violation', limit: 60, intervalMs: 60000 }]
      }
    }
  },
  telnet: {
    enabled: false,
    defaultPort: TELNET_DEFAULTS.PORT,
    timeout: TELNET_DEFAULTS.TIMEOUT_MS,
    term: TELNET_DEFAULTS.TERM,
    auth: {
      loginPrompt: TELNET_DEFAULTS.LOGIN_PROMPT,
      passwordPrompt: TELNET_DEFAULTS.PASSWORD_PROMPT,
      failurePattern: TELNET_DEFAULTS.FAILURE_PATTERN,
      expectTimeout: TELNET_DEFAULTS.EXPECT_TIMEOUT_MS,
    },
    allowedSubnets: [],
  },
}

/**
 * Build a deep-cloned SSH config from defaults
 */
function buildSshConfig(): Config['ssh'] {
  const base = DEFAULT_CONFIG_BASE.ssh
  const result: Config['ssh'] = {
    host: base.host,
    port: base.port,
    term: base.term,
    readyTimeout: base.readyTimeout,
    keepaliveInterval: base.keepaliveInterval,
    keepaliveCountMax: base.keepaliveCountMax,
    alwaysSendKeyboardInteractivePrompts: base.alwaysSendKeyboardInteractivePrompts,
    disableInteractiveAuth: base.disableInteractiveAuth,
    algorithms: {
      cipher: [...base.algorithms.cipher],
      compress: [...base.algorithms.compress],
      hmac: [...base.algorithms.hmac],
      kex: [...base.algorithms.kex],
      serverHostKey: [...base.algorithms.serverHostKey],
    },
    allowedSubnets: base.allowedSubnets == null ? [] : [...base.allowedSubnets],
    allowedAuthMethods: [...base.allowedAuthMethods],
    hostKeyVerification: cloneHostKeyVerificationConfig(base.hostKeyVerification),
  }

  // Conditionally add optional properties to satisfy exactOptionalPropertyTypes
  if (base.maxExecOutputBytes !== undefined) {
    result.maxExecOutputBytes = base.maxExecOutputBytes
  }
  if (base.outputRateLimitBytesPerSec !== undefined) {
    result.outputRateLimitBytesPerSec = base.outputRateLimitBytesPerSec
  }
  if (base.socketHighWaterMark !== undefined) {
    result.socketHighWaterMark = base.socketHighWaterMark
  }
  if (base.sftp !== undefined) {
    result.sftp = cloneSftpConfig(base.sftp)
  }
  if (base.algorithmAudit !== undefined) {
    result.algorithmAudit = { enabled: base.algorithmAudit.enabled }
  }

  return result
}

/**
 * Create a complete default configuration with session secret
 * Deep clones nested objects to prevent mutation
 * If no sessionSecret is provided, generates a secure one
 */
export function createCompleteDefaultConfig(sessionSecret?: string): Config {
  // Generate a secure secret if none provided
  const secret = sessionSecret ?? crypto.randomBytes(32).toString('hex')
  const loggingConfig = cloneLoggingConfig(DEFAULT_CONFIG_BASE.logging)
  const telnetConfig = DEFAULT_CONFIG_BASE.telnet === undefined
    ? undefined
    : cloneTelnetConfig(DEFAULT_CONFIG_BASE.telnet)
  return {
    listen: { ...DEFAULT_CONFIG_BASE.listen },
    http: { origins: [...DEFAULT_CONFIG_BASE.http.origins] },
    user: { ...DEFAULT_CONFIG_BASE.user },
    ssh: buildSshConfig(),
    header: { ...DEFAULT_CONFIG_BASE.header },
    options: { ...DEFAULT_CONFIG_BASE.options },
    session: {
      ...DEFAULT_CONFIG_BASE.session,
      secret,
    },
    sso: {
      ...DEFAULT_CONFIG_BASE.sso,
      trustedProxies: [...DEFAULT_CONFIG_BASE.sso.trustedProxies],
      headerMapping: { ...DEFAULT_CONFIG_BASE.sso.headerMapping },
    },
    csp: {
      ...DEFAULT_CONFIG_BASE.csp,
      connectSrc: [...DEFAULT_CONFIG_BASE.csp.connectSrc],
      frameAncestors: [...DEFAULT_CONFIG_BASE.csp.frameAncestors],
    },
    ...(loggingConfig === undefined ? {} : { logging: loggingConfig }),
    ...(telnetConfig === undefined ? {} : { telnet: telnetConfig }),
  }
}

function cloneLoggingConfig(config: LoggingConfig | undefined): LoggingConfig | undefined {
  if (config === undefined) {
    return undefined
  }

  const clonedControls = cloneLoggingControls(config.controls)
  const clonedStdout = cloneLoggingStdout(config.stdout)
  const clonedSyslog = cloneLoggingSyslog(config.syslog)

  return {
    ...(config.namespace === undefined ? {} : { namespace: config.namespace }),
    ...(config.minimumLevel === undefined ? {} : { minimumLevel: config.minimumLevel }),
    ...(clonedControls === undefined ? {} : { controls: clonedControls }),
    ...(clonedStdout === undefined ? {} : { stdout: clonedStdout }),
    ...(clonedSyslog === undefined ? {} : { syslog: clonedSyslog })
  }
}

function cloneLoggingControls(
  controls: LoggingControlsConfig | undefined
): LoggingControlsConfig | undefined {
  if (controls === undefined) {
    return undefined
  }

  const sampling = cloneLoggingSampling(controls.sampling)
  const rateLimit = cloneLoggingRateLimit(controls.rateLimit)

  if (sampling === undefined && rateLimit === undefined) {
    return {}
  }

  return {
    ...(sampling === undefined ? {} : { sampling }),
    ...(rateLimit === undefined ? {} : { rateLimit })
  }
}

function cloneLoggingSampling(
  sampling: LoggingSamplingConfig | undefined
): LoggingSamplingConfig | undefined {
  if (sampling === undefined) {
    return undefined
  }

  return {
    ...(sampling.defaultSampleRate === undefined ? {} : { defaultSampleRate: sampling.defaultSampleRate }),
    ...(sampling.rules === undefined
      ? {}
      : {
          rules: sampling.rules.map((rule) => ({ ...rule }))
        })
  }
}

function cloneLoggingRateLimit(
  rateLimit: LoggingRateLimitConfig | undefined
): LoggingRateLimitConfig | undefined {
  if (rateLimit === undefined) {
    return undefined
  }

  return {
    ...(rateLimit.rules === undefined
      ? {}
      : {
          rules: rateLimit.rules.map((rule) => ({ ...rule }))
        })
  }
}

function cloneLoggingStdout(
  stdout: LoggingStdoutConfig | undefined
): LoggingStdoutConfig | undefined {
  if (stdout === undefined) {
    return undefined
  }

  return {
    enabled: stdout.enabled,
    ...(stdout.minimumLevel === undefined ? {} : { minimumLevel: stdout.minimumLevel })
  }
}

function cloneLoggingSyslog(
  syslog: LoggingSyslogConfig | undefined
): LoggingSyslogConfig | undefined {
  if (syslog === undefined) {
    return undefined
  }

  const clonedTls = cloneLoggingSyslogTls(syslog.tls)

  const base: LoggingSyslogConfig = {
    enabled: syslog.enabled,
    ...(syslog.host === undefined ? {} : { host: syslog.host }),
    ...(syslog.port === undefined ? {} : { port: syslog.port }),
    ...(syslog.appName === undefined ? {} : { appName: syslog.appName }),
    ...(syslog.enterpriseId === undefined ? {} : { enterpriseId: syslog.enterpriseId }),
    ...(syslog.bufferSize === undefined ? {} : { bufferSize: syslog.bufferSize }),
    ...(syslog.flushIntervalMs === undefined ? {} : { flushIntervalMs: syslog.flushIntervalMs }),
    ...(syslog.includeJson === undefined ? {} : { includeJson: syslog.includeJson })
  }

  return clonedTls === undefined ? base : { ...base, tls: clonedTls }
}

function cloneLoggingSyslogTls(
  tls: LoggingSyslogTlsConfig | undefined
): LoggingSyslogTlsConfig | undefined {
  if (tls === undefined) {
    return undefined
  }

  return {
    enabled: tls.enabled,
    ...(tls.caFile === undefined ? {} : { caFile: tls.caFile }),
    ...(tls.certFile === undefined ? {} : { certFile: tls.certFile }),
    ...(tls.keyFile === undefined ? {} : { keyFile: tls.keyFile }),
    ...(tls.rejectUnauthorized === undefined ? {} : { rejectUnauthorized: tls.rejectUnauthorized })
  }
}

/**
 * Deep clone telnet configuration
 */
function cloneTelnetConfig(telnet: TelnetConfig): TelnetConfig {
  return {
    enabled: telnet.enabled,
    defaultPort: telnet.defaultPort,
    timeout: telnet.timeout,
    term: telnet.term,
    auth: {
      loginPrompt: telnet.auth.loginPrompt,
      passwordPrompt: telnet.auth.passwordPrompt,
      failurePattern: telnet.auth.failurePattern,
      expectTimeout: telnet.auth.expectTimeout,
    },
    allowedSubnets: [...telnet.allowedSubnets],
  }
}

/**
 * Deep clone SFTP configuration
 */
function cloneSftpConfig(sftp: SftpConfig): SftpConfig {
  return {
    backend: sftp.backend,
    enabled: sftp.enabled,
    maxFileSize: sftp.maxFileSize,
    transferRateLimitBytesPerSec: sftp.transferRateLimitBytesPerSec,
    chunkSize: sftp.chunkSize,
    maxConcurrentTransfers: sftp.maxConcurrentTransfers,
    allowedPaths: sftp.allowedPaths === null ? null : [...sftp.allowedPaths],
    blockedExtensions: [...sftp.blockedExtensions],
    timeout: sftp.timeout,
  }
}

/**
 * Deep clone host key verification configuration
 */
function cloneHostKeyVerificationConfig(config: HostKeyVerificationConfig): HostKeyVerificationConfig {
  return {
    enabled: config.enabled,
    mode: config.mode,
    unknownKeyAction: config.unknownKeyAction,
    serverStore: {
      enabled: config.serverStore.enabled,
      dbPath: config.serverStore.dbPath,
    },
    clientStore: {
      enabled: config.clientStore.enabled,
    },
  }
}
