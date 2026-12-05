// server
// app/config.ts

import { inspect } from 'node:util'
import { enhanceConfig, ok, err } from './utils/index.js'
import {
  createNamespacedDebug,
  logThemingConfigWarning,
  logTransportConfigWarning,
  logTerminalConfigWarning,
  logConnectionInfoConfigWarning,
  logBasicAuthHostsConfigWarning,
  logAllowedSubnetsConfigWarning,
  logBooleanEnvConfigWarning,
  logAlgorithmPresetConfigWarning,
  logAlgorithmAuditConfigWarning,
  logDeprecatedEnvVarWarning,
  logGeneratedSessionSecretWarning
} from './logger.js'
import { ConfigError } from './errors.js'
import type { Config, ConfigValidationError } from './types/config.js'
import { BASIC_AUTH_ALLOWED_HOSTS_ENV, mapEnvironmentVariables } from './config/env-mapper.js'
import { parseBasicAuthAllowedHosts } from './auth/basic-auth-target.js'
import { normalizeAllowedSubnets } from './ssh/subnet-entry.js'
import { parseTransports } from './config/transport-parser.js'
import {
  parseShiftEnterNewlineFile,
  SHIFT_ENTER_NEWLINE_SETTING
} from './config/terminal-option-parser.js'
import {
  CONNECTION_INFO_ENV,
  parseConnectionInfoFile
} from './config/connection-info-option.js'
import {
  readConfigFile,
  resolveConfigFile,
  configLocationToPath,
  type ConfigFileResolution
} from './config/config-loader.js'
import {
  createDefaultConfig,
  processConfig as processConfigPure,
  parseConfigJson,
  createCorsConfig as createCorsConfigPure
} from './config/config-processor.js'
import { maskSensitiveConfig } from './config/safe-logging.js'
import type { Result } from './types/result.js'
import { resolveAllowedAuthMethods } from './config/auth-method-parser.js'
import { ALGORITHM_ENV_VARS } from './constants/algorithm-env-vars.js'
import { resolveAlgorithmPreset } from './config/algorithm-presets.js'
import { algorithmAuditFields, resolveAlgorithmAudit } from './config/algorithm-audit.js'

const debug = createNamespacedDebug('config')

// Session secret will be generated inside loadEnhancedConfig if needed

/**
 * Normalize the config.json `options.transport` field into the validated
 * array form the schema expects. Invalid or malformed values are dropped
 * with a warning rather than failing config load (fail-safe to the
 * client's own default, #549). This is the single normalization point for
 * the config.json source; the env source is normalized separately in
 * `resolveTransportEnv` (app/config/env-mapper.ts).
 * @pure
 */
function normalizeFileConfigTransport(
  fileConfig: Partial<Config>
): { readonly config: Partial<Config>; readonly warning: string | undefined } {
  const rawOptions = fileConfig.options as Record<string, unknown> | undefined
  if (rawOptions === undefined || !('transport' in rawOptions)) {
    return { config: fileConfig, warning: undefined }
  }

  const parsed = parseTransports(rawOptions['transport'])
  const nextOptions: Record<string, unknown> = { ...rawOptions }
  if (parsed.transports === undefined) {
    delete nextOptions['transport']
  } else {
    nextOptions['transport'] = parsed.transports
  }

  return {
    config: { ...fileConfig, options: nextOptions as unknown as Config['options'] },
    warning: parsed.warning
  }
}

/**
 * Normalize the config.json `options.terminal.shiftEnterNewline` field. The
 * setting is opt-in, so a non-boolean value falls back to false with a
 * warning rather than failing config load (ADR 0002, #649). Other
 * `options.terminal` content is left for the schema to judge.
 * @pure
 */
function normalizeFileConfigTerminal(
  fileConfig: Partial<Config>
): { readonly config: Partial<Config>; readonly warning: string | undefined } {
  const rawOptions = fileConfig.options as Record<string, unknown> | undefined
  const rawTerminal = rawOptions?.['terminal']
  if (
    rawOptions === undefined ||
    typeof rawTerminal !== 'object' ||
    rawTerminal === null ||
    !('shiftEnterNewline' in rawTerminal)
  ) {
    return { config: fileConfig, warning: undefined }
  }

  const terminal = rawTerminal as Record<string, unknown>
  const parsed = parseShiftEnterNewlineFile(terminal['shiftEnterNewline'])
  if (parsed.warning === undefined) {
    return { config: fileConfig, warning: undefined }
  }

  const nextOptions: Record<string, unknown> = {
    ...rawOptions,
    terminal: { ...terminal, shiftEnterNewline: parsed.value }
  }
  return {
    config: { ...fileConfig, options: nextOptions as unknown as Config['options'] },
    warning: parsed.warning
  }
}

/**
 * Normalize the config.json `options.connectionInfo` field (#679). The
 * setting is opt-in, so a non-boolean value falls back to false with a
 * warning rather than failing config load (ADR 0002).
 * @pure
 */
function normalizeFileConfigConnectionInfo(
  fileConfig: Partial<Config>
): { readonly config: Partial<Config>; readonly warning: string | undefined } {
  const rawOptions = fileConfig.options as Record<string, unknown> | undefined
  if (rawOptions === undefined || !('connectionInfo' in rawOptions)) {
    return { config: fileConfig, warning: undefined }
  }

  const parsed = parseConnectionInfoFile(rawOptions['connectionInfo'])
  if (parsed.warning === undefined) {
    return { config: fileConfig, warning: undefined }
  }

  const nextOptions: Record<string, unknown> = { ...rawOptions, connectionInfo: parsed.value }
  return {
    config: { ...fileConfig, options: nextOptions as unknown as Config['options'] },
    warning: parsed.warning
  }
}

/**
 * Normalize the config.json `ssh.basicAuthAllowedHosts` field: invalid
 * entries, or a value that is not a list, are dropped with a warning rather
 * than failing config load (ADR 0002).
 * @pure
 */
function normalizeFileConfigBasicAuthHosts(
  fileConfig: Partial<Config>
): { readonly config: Partial<Config>; readonly warnings: readonly string[] } {
  const rawSsh = fileConfig.ssh as Record<string, unknown> | undefined
  if (rawSsh === undefined || !('basicAuthAllowedHosts' in rawSsh)) {
    return { config: fileConfig, warnings: [] }
  }

  const parsed = parseBasicAuthAllowedHosts(rawSsh['basicAuthAllowedHosts'])
  const nextSsh: Record<string, unknown> = { ...rawSsh }
  if (parsed.hosts === undefined) {
    delete nextSsh['basicAuthAllowedHosts']
  } else {
    nextSsh['basicAuthAllowedHosts'] = parsed.hosts
  }
  return {
    config: { ...fileConfig, ssh: nextSsh as unknown as Config['ssh'] },
    warnings: parsed.warnings
  }
}

/**
 * Resolve the config.json `ssh.algorithms.preset` key. The preset supplies
 * all five lists and the per-category lists set beside it override theirs,
 * the same rule as the environment variables. The `preset` key itself is
 * removed; an unknown name is dropped with a warning (ADR 0002).
 * @pure
 */
function normalizeFileConfigAlgorithms(
  fileConfig: Partial<Config>
): { readonly config: Partial<Config>; readonly warning: string | undefined } {
  const rawSsh = fileConfig.ssh as Record<string, unknown> | undefined
  const rawAlgorithms = rawSsh?.['algorithms']
  if (
    rawSsh === undefined ||
    typeof rawAlgorithms !== 'object' ||
    rawAlgorithms === null ||
    !('preset' in rawAlgorithms)
  ) {
    return { config: fileConfig, warning: undefined }
  }

  const { preset, ...explicit } = rawAlgorithms as Record<string, unknown>
  const resolved = resolveAlgorithmPreset(preset, explicit)
  const nextSsh: Record<string, unknown> = {
    ...rawSsh,
    algorithms: resolved.algorithms ?? explicit
  }
  return {
    config: { ...fileConfig, ssh: nextSsh as unknown as Config['ssh'] },
    warning: resolved.warning
  }
}

/**
 * Normalize the config.json `ssh.algorithmAudit` block: `enabled` and
 * `profile` are parsed, and invalid values are dropped with a warning
 * (ADR 0002). A block that is not an object is dropped.
 * @pure
 */
function normalizeFileConfigAlgorithmAudit(
  fileConfig: Partial<Config>
): { readonly config: Partial<Config>; readonly warnings: readonly string[] } {
  const rawSsh = fileConfig.ssh as Record<string, unknown> | undefined
  if (rawSsh === undefined || !('algorithmAudit' in rawSsh)) {
    return { config: fileConfig, warnings: [] }
  }

  const rawAudit = rawSsh['algorithmAudit']
  const nextSsh: Record<string, unknown> = { ...rawSsh }
  if (typeof rawAudit !== 'object' || rawAudit === null || Array.isArray(rawAudit)) {
    delete nextSsh['algorithmAudit']
    return {
      config: { ...fileConfig, ssh: nextSsh as unknown as Config['ssh'] },
      warnings: ['algorithmAudit must be an object with enabled and profile']
    }
  }

  const audit = rawAudit as Record<string, unknown>
  const resolved = resolveAlgorithmAudit(audit['enabled'], audit['profile'])
  nextSsh['algorithmAudit'] = algorithmAuditFields(resolved)
  return {
    config: { ...fileConfig, ssh: nextSsh as unknown as Config['ssh'] },
    warnings: resolved.warnings
  }
}

/**
 * Validate ssh.allowedSubnets and telnet.allowedSubnets on the merged
 * config (config.json and environment alike). Entries that do not parse
 * are dropped with a warning; a list with no valid entry refuses every
 * target (ADR 0002: the server still starts).
 * @pure
 */
function normalizeConfigSubnets(
  config: Config
): { readonly config: Config; readonly warnings: readonly string[] } {
  const ssh = normalizeAllowedSubnets('ssh.allowedSubnets', config.ssh.allowedSubnets ?? [])
  const telnetConfig = config.telnet
  if (telnetConfig === undefined) {
    return { config: { ...config, ssh: { ...config.ssh, allowedSubnets: ssh.subnets } }, warnings: ssh.warnings }
  }
  const telnet = normalizeAllowedSubnets('telnet.allowedSubnets', telnetConfig.allowedSubnets)
  return {
    config: {
      ...config,
      ssh: { ...config.ssh, allowedSubnets: ssh.subnets },
      telnet: { ...telnetConfig, allowedSubnets: telnet.subnets }
    },
    warnings: [...ssh.warnings, ...telnet.warnings]
  }
}

async function loadFileConfig(
  resolution: ConfigFileResolution,
  resolvedPath: string | undefined
): Promise<Result<Partial<Config> | undefined, ConfigValidationError[]>> {
  if (!resolution.exists) {
    debug('No config file found at %s, using environment variables and defaults', resolvedPath)
    return ok(undefined)
  }

  const fileResult = await readConfigFile(resolution.location)
  if (!fileResult.ok) {
    const error = fileResult.error as { code?: string }
    if (error.code === 'ENOENT') {
      debug('Config file not found (expected):', resolvedPath)
      return ok(undefined)
    }
    return err([{
      path: 'config.json',
      message: `Failed to read config file: ${fileResult.error.message}`,
    }])
  }

  const parseResult = parseConfigJson(fileResult.value)
  if (!parseResult.ok) {
    return err([{
      path: 'config.json',
      message: `Failed to parse config JSON: ${parseResult.error.message}`,
    }])
  }

  const { config: normalizedConfig, warning: transportWarning } =
    normalizeFileConfigTransport(parseResult.value)
  if (transportWarning !== undefined) {
    logTransportConfigWarning({ source: 'config.json', reason: transportWarning })
  }

  const { config: terminalConfig, warning: terminalWarning } =
    normalizeFileConfigTerminal(normalizedConfig)
  if (terminalWarning !== undefined) {
    logTerminalConfigWarning({
      source: 'config.json',
      setting: SHIFT_ENTER_NEWLINE_SETTING,
      reason: terminalWarning
    })
  }

  const { config: connectionInfoConfig, warning: connectionInfoWarning } =
    normalizeFileConfigConnectionInfo(terminalConfig)
  if (connectionInfoWarning !== undefined) {
    logConnectionInfoConfigWarning({ source: 'config.json', reason: connectionInfoWarning })
  }

  const { config: basicAuthHostsConfig, warnings: basicAuthHostsWarnings } =
    normalizeFileConfigBasicAuthHosts(connectionInfoConfig)
  for (const reason of basicAuthHostsWarnings) {
    logBasicAuthHostsConfigWarning({ source: 'config.json', reason })
  }

  const { config: algorithmsConfig, warning: presetWarning } =
    normalizeFileConfigAlgorithms(basicAuthHostsConfig)
  if (presetWarning !== undefined) {
    logAlgorithmPresetConfigWarning({ source: 'config.json', reason: presetWarning })
  }

  const { config: auditConfig, warnings: auditWarnings } =
    normalizeFileConfigAlgorithmAudit(algorithmsConfig)
  for (const reason of auditWarnings) {
    logAlgorithmAuditConfigWarning({ source: 'config.json', reason })
  }

  return ok(auditConfig)
}

/**
 * Treat empty-string secrets as unset: the env-mapper's parseEnvValue('', 'string')
 * yields null, so an empty env value never supplies a usable secret.
 * @pure
 */
function normalizeSessionSecret(value: string | undefined): string | undefined {
  return value === '' ? undefined : value
}

/**
 * Drop a null session.secret produced by mapping an empty WEBSSH2_SESSION_SECRET
 * (parseEnvValue('', 'string') yields null) so the env tier treats it as unset
 * instead of overriding lower tiers and failing schema validation.
 * @pure
 */
function withoutNullSessionSecret(envConfig: Record<string, unknown>): Record<string, unknown> {
  const session = envConfig['session']
  if (typeof session !== 'object' || session === null) {
    return envConfig
  }
  const sessionRecord = session as Record<string, unknown>
  if (sessionRecord['secret'] !== null) {
    return envConfig
  }
  const restSession = Object.fromEntries(
    Object.entries(sessionRecord).filter(([key]) => key !== 'secret')
  )
  const result: Record<string, unknown> = { ...envConfig }
  if (Object.keys(restSession).length === 0) {
    delete result['session']
  } else {
    result['session'] = restSession
  }
  return result
}

/**
 * Determine whether the session secret had to be generated because no source
 * (explicit parameter, WEBSSH2_SESSION_SECRET env var, or config file) provided one.
 *
 * The legacy WEBSSH_SESSION_SECRET env var is intentionally NOT consulted here:
 * it only takes effect via loadConfigAsync's explicit `sessionSecret` seed, which
 * the first clause already covers. The env-mapper never maps the legacy name, so
 * for a direct caller passing it in `env` the secret really is generated.
 * @pure
 */
function isSessionSecretGenerated(
  sessionSecret: string | undefined,
  env: Record<string, string | undefined>,
  fileConfig: Partial<Config> | undefined
): boolean {
  return (
    sessionSecret === undefined &&
    normalizeSessionSecret(env['WEBSSH2_SESSION_SECRET']) === undefined &&
    fileConfig?.session?.secret === undefined
  )
}

export async function loadEnhancedConfig(
  resolution: ConfigFileResolution,
  sessionSecret?: string,
  env?: Record<string, string | undefined>,
  onGeneratedSecret?: () => void
): Promise<Result<Config, ConfigValidationError[]>> {
  const loadStartTime = Date.now()
  debug('Config loading started', { timestamp: loadStartTime })

  // Start with default config (empty-string secrets are treated as unset)
  const effectiveSessionSecret = normalizeSessionSecret(sessionSecret)
  const defaultConfig = createDefaultConfig(effectiveSessionSecret)
  debug('Default config loaded', {
    algorithms: {
      kex: defaultConfig.ssh.algorithms.kex,
      hmac: defaultConfig.ssh.algorithms.hmac,
      cipher: defaultConfig.ssh.algorithms.cipher,
      serverHostKey: defaultConfig.ssh.algorithms.serverHostKey
    }
  })
  const resolvedPath = configLocationToPath(resolution.location)

  // Load file config if a valid location exists
  const fileConfigResult = await loadFileConfig(resolution, resolvedPath)
  if (!fileConfigResult.ok) {
    return fileConfigResult
  }
  const fileConfig = fileConfigResult.value

  // Load environment config
  const resolvedEnv = env ?? process.env

  // The default-config tier generated a random secret only when no source
  // (parameter, env var, or config file) supplied one — surface that.
  if (
    onGeneratedSecret !== undefined &&
    isSessionSecretGenerated(effectiveSessionSecret, resolvedEnv, fileConfig)
  ) {
    onGeneratedSecret()
  }

  const envConfig = withoutNullSessionSecret(
    mapEnvironmentVariables(resolvedEnv, {
      onThemingWarning: (warning) => {
        logThemingConfigWarning(warning)
      },
      onTransportWarning: (warning) => {
        logTransportConfigWarning({ source: 'WEBSSH2_OPTIONS_TRANSPORT', reason: warning })
      },
      onBasicAuthHostsWarning: (reason) => {
        logBasicAuthHostsConfigWarning({ source: BASIC_AUTH_ALLOWED_HOSTS_ENV, reason })
      },
      onAlgorithmPresetWarning: (reason) => {
        logAlgorithmPresetConfigWarning({ source: ALGORITHM_ENV_VARS.PRESET, reason })
      },
      onAlgorithmAuditWarning: (warning) => {
        logAlgorithmAuditConfigWarning(warning)
      },
      onBooleanWarning: (warning) => {
        logBooleanEnvConfigWarning(warning)
      },
      onConnectionInfoWarning: (reason) => {
        logConnectionInfoConfigWarning({ source: CONNECTION_INFO_ENV, reason })
      },
      onTerminalWarning: (warning) => {
        logTerminalConfigWarning({
          source: 'WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE',
          setting: SHIFT_ENTER_NEWLINE_SETTING,
          reason: warning
        })
      }
    })
  )

  // Log environment variables for algorithm debugging
  debug('Environment variables mapped', {
    envAlgorithms: (envConfig as { ssh?: { algorithms?: Record<string, unknown> } }).ssh?.algorithms,
    rawEnvVars: {
      preset: resolvedEnv[ALGORITHM_ENV_VARS.PRESET],
      kex: resolvedEnv[ALGORITHM_ENV_VARS.KEX],
      hmac: resolvedEnv[ALGORITHM_ENV_VARS.HMAC],
      cipher: resolvedEnv[ALGORITHM_ENV_VARS.CIPHER],
      serverHostKey: resolvedEnv[ALGORITHM_ENV_VARS.SERVER_HOST_KEY]
    }
  })

  // Process and merge configs
  const processResult = processConfigPure(
    defaultConfig,
    fileConfig,
    envConfig
  )
  
  if (!processResult.ok) {
    return err([{
      path: '',
      message: processResult.error.message,
      value: processResult.error.originalConfig,
    }])
  }

  // Log final merged config for algorithm debugging
  const loadEndTime = Date.now()
  debug('Final config merged', {
    loadDurationMs: loadEndTime - loadStartTime,
    algorithms: {
      kex: processResult.value.ssh.algorithms.kex,
      hmac: processResult.value.ssh.algorithms.hmac,
      cipher: processResult.value.ssh.algorithms.cipher,
      serverHostKey: processResult.value.ssh.algorithms.serverHostKey
    }
  })

  const authResolution = resolveAllowedAuthMethods({
    rawValues: processResult.value.ssh.allowedAuthMethods,
  })

  if (!authResolution.ok) {
    return err([{
      path: 'ssh.allowedAuthMethods',
      message: authResolution.error.message,
    }])
  }

  if (authResolution.value.warnings.length > 0) {
    for (const warning of authResolution.value.warnings) {
      debug('Ignoring unknown SSH auth method token: %s', warning.token)
    }
  }

  const subnets = normalizeConfigSubnets(processResult.value)
  for (const reason of subnets.warnings) {
    logAllowedSubnetsConfigWarning({ reason })
  }

  const configWithAuthMethods: Config = {
    ...subnets.config,
    ssh: {
      ...subnets.config.ssh,
      allowedAuthMethods: [...authResolution.value.methods],
    },
  }

  // Enhance with branded types validation
  return enhanceConfig(configWithAuthMethods)
}

/**
 * Resolve the session secret seed from the environment.
 * Prefers the canonical WEBSSH2_SESSION_SECRET; falls back to the deprecated
 * pre-2.0 WEBSSH_SESSION_SECRET name (with a deprecation warning).
 * Empty-string values are treated as unset.
 */
function resolveSessionSecretFromEnv(): string | undefined {
  const canonical = normalizeSessionSecret(process.env['WEBSSH2_SESSION_SECRET'])
  const legacy = normalizeSessionSecret(process.env['WEBSSH_SESSION_SECRET'])
  if (canonical === undefined && legacy !== undefined) {
    logDeprecatedEnvVarWarning('WEBSSH_SESSION_SECRET', 'WEBSSH2_SESSION_SECRET')
  }
  return canonical ?? legacy
}

export async function loadConfigAsync(): Promise<Config> {
  debug('Using enhanced configuration implementation')
  const resolution = resolveConfigFile()
  const configPath = configLocationToPath(resolution.location)
  const sessionSecret = resolveSessionSecretFromEnv()

  const result = await loadEnhancedConfig(
    resolution,
    sessionSecret,
    undefined,
    logGeneratedSessionSecretWarning
  )
  
  if (result.ok) {
    // Config loaded successfully, continue
  } else {
    // Check if it's a real error or just normal operation with env vars
    const errors = result.error
    const hasRealError = errors.some(e =>
      !e.path.includes('config.json') ||
      !e.message.includes('ENOENT')
    )

    if (hasRealError) {
      debug('Config validation error: %O', result.error)
      throw new ConfigError(
        `Configuration validation failed: ${errors.map(e => e.message).join(', ')}`
      )
    } else {
      // This shouldn't happen but keeping as safety
      debug('Config returned an unexpected result, check the implementation')
      throw new ConfigError('Configuration loading failed unexpectedly')
    }
  }
  
  // Check if config.json was found or just using env/defaults
  if (resolution.exists) {
    debug('Configuration loaded from %s and environment variables', configPath)
  } else {
    debug('No config.json found at %s, configuration loaded from environment variables and defaults', configPath)
  }
  
  const finalConfig = result.value
  const maskedConfig = maskSensitiveConfig(finalConfig)
  // Use util.inspect with depth=null to show all nested arrays (especially algorithms)
  debug('Loaded configuration: %s', inspect(maskedConfig, { depth: null, colors: false }))
  return finalConfig
}

/**
 * Module-level singleton for configuration management.
 *
 * Lifecycle:
 * - Initially null until first getConfig() call
 * - Populated once via loadConfigAsync() on first access
 * - Cached for subsequent calls to avoid redundant file I/O
 * - Reset via resetConfigForTesting() in test environments only
 *
 * @internal
 */
let configInstance: Config | null = null
let configLoadPromise: Promise<Config> | null = null

export function getConfig(): Promise<Config> {
  if (configInstance != null) {
    return Promise.resolve(configInstance)
  }
  configLoadPromise ??= loadConfigAsync().then((cfg) => {
    configInstance = cfg
    ;(
      configInstance as Config & {
        getCorsConfig?: () => { origin: string[]; methods: string[]; credentials: boolean }
      }
    ).getCorsConfig = getCorsConfig
    return configInstance
  })
  return configLoadPromise
}

export function getCorsConfig(): { origin: string[]; methods: string[]; credentials: boolean } {
  const currentConfig = configInstance
  if (currentConfig == null) {
    throw new ConfigError('Configuration not loaded. Call getConfig() first.')
  }
  
  // Create CORS configuration
  return createCorsConfigPure(currentConfig)
}

export function resetConfigForTesting(): void {
  configInstance = null
  configLoadPromise = null
  debug('Config instance reset for testing')
}
