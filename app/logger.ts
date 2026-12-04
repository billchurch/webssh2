// server
// app/logger.ts

import type { AlgorithmAuditConfigWarning } from './config/env-mapper.js'
import createDebug, { type Debugger } from 'debug'
import {
  createStructuredLogger,
  type StructuredLoggerOptions,
  type StructuredLogger
} from './logging/structured-logger.js'
import { createStdoutTransport, type LogTransport } from './logging/stdout-transport.js'
import { createCompositeTransport, createNoopTransport } from './logging/composite-transport.js'
import { createLevelFilteredTransport } from './logging/transport-filters.js'
import { createSyslogTransport } from './logging/syslog-transport.js'
import type { LogContext } from './logging/log-context.js'
import type { Config, LoggingConfig } from './types/config.js'
import type { SecurityPostureWarning } from './security-posture.js'
import type { ExtractedCspReport } from './security/csp-report.js'

let defaultStructuredLogger = createStructuredLogger({
  namespace: 'webssh2:app',
  minimumLevel: 'info'
})

export interface AppStructuredLoggerOptions extends StructuredLoggerOptions {
  readonly config?: Config
}

export function createNamespacedDebug(namespace: string): Debugger {
  return createDebug(`webssh2:${namespace}`)
}

export function createAppStructuredLogger(
  options: AppStructuredLoggerOptions = {}
): StructuredLogger {
  const {
    config,
    transport: customTransport,
    namespace: explicitNamespace,
    minimumLevel: explicitMinimumLevel,
    controls: explicitControls,
    ...rest
  } = options

  const loggingConfig = config?.logging
  const namespace = resolveNamespace(explicitNamespace, loggingConfig)
  const minimumLevel = resolveMinimumLevel(explicitMinimumLevel, loggingConfig)
  const controls = resolveControls(explicitControls, loggingConfig)
  const transport = buildTransport({
    ...(customTransport === undefined ? {} : { customTransport }),
    ...(loggingConfig === undefined ? {} : { loggingConfig })
  })

  return createStructuredLogger({
    ...rest,
    namespace,
    ...(minimumLevel === undefined ? {} : { minimumLevel }),
    ...(controls === undefined ? {} : { controls }),
    transport
  })
}

export interface ThemingConfigWarning {
  readonly source: string
  readonly path: string
  readonly reason: string
}

export function logThemingConfigWarning(warning: ThemingConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'theming_config_invalid',
    message: 'Theming configuration entry rejected',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source,
      path: warning.path
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit theming config warning log:', result.error)
  }
}

export interface TransportConfigWarning {
  readonly source: string
  readonly reason: string
}

export function logTransportConfigWarning(warning: TransportConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'transport_config_invalid',
    message: 'Transport configuration entry rejected',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit transport config warning log:', result.error)
  }
}

export interface TerminalConfigWarning {
  readonly source: string
  readonly setting: string
  readonly reason: string
}

export function logTerminalConfigWarning(warning: TerminalConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'terminal_config_invalid',
    message: 'Terminal configuration value invalid; using default',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source,
      setting: warning.setting
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit terminal config warning log:', result.error)
  }
}

export interface ConnectionInfoConfigWarning {
  readonly source: string
  readonly reason: string
}

export function logConnectionInfoConfigWarning(warning: ConnectionInfoConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'connection_info_config_invalid',
    message: 'Connection info configuration value invalid; using default',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit connection info config warning log:', result.error)
  }
}

export interface BasicAuthHostsConfigWarning {
  readonly source: string
  readonly reason: string
}

export function logBasicAuthHostsConfigWarning(warning: BasicAuthHostsConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'basic_auth_hosts_config_invalid',
    message: 'ssh.basicAuthAllowedHosts entry rejected',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit basicAuthAllowedHosts config warning log:', result.error)
  }
}

export interface AlgorithmPresetConfigWarning {
  readonly source: string
  readonly reason: string
}

export function logAlgorithmPresetConfigWarning(warning: AlgorithmPresetConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'algorithm_preset_config_invalid',
    message: 'SSH algorithm preset ignored',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit algorithm preset config warning log:', result.error)
  }
}

export function logAlgorithmAuditConfigWarning(warning: AlgorithmAuditConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'algorithm_audit_config_invalid',
    message: 'SSH algorithm audit setting ignored',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit algorithm audit config warning log:', result.error)
  }
}

export function logSecurityPostureWarning(warning: SecurityPostureWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'security_posture',
    message: warning.message,
    context: {
      status: 'failure',
      reason: warning.check
    },
    data: {
      configKey: warning.configKey,
      remediation: warning.remediation,
      ...(warning.algorithms === undefined ? {} : { algorithms: [...warning.algorithms] })
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit security posture warning log:', result.error)
  }
}

export interface CspViolationMeta {
  readonly clientIp?: string
  readonly userAgent?: string
}

export function logCspViolation(report: ExtractedCspReport, meta: CspViolationMeta): void {
  const message = `CSP violation: ${report.directive ?? 'unknown'} blocked ${report.blockedUri ?? 'unknown'}`
  const context: LogContext = {
    subsystem: 'security',
    ...(meta.clientIp === undefined ? {} : { clientIp: meta.clientIp }),
    ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
    ...(report.directive === undefined ? {} : { reason: report.directive })
  }
  const entry = {
    event: 'csp_violation' as const,
    message,
    context,
    data: { ...report } as Record<string, unknown>
  }
  const result = defaultStructuredLogger.warn(entry)
  if (!result.ok) {
    console.warn('Failed to emit csp_violation log:', result.error)
  }
}

export function logDeprecatedEnvVarWarning(oldName: string, newName: string): void {
  const result = defaultStructuredLogger.warn({
    event: 'env_var_deprecated',
    message:
      `Environment variable ${oldName} is deprecated; rename it to ${newName}. ` +
      'Support for the old name will be removed in a future release.',
    context: {
      status: 'failure',
      reason: 'deprecated_env_var'
    },
    data: {
      oldName,
      newName
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit deprecated env var warning log:', result.error)
  }
}

export function logGeneratedSessionSecretWarning(): void {
  const result = defaultStructuredLogger.warn({
    event: 'session_secret_generated',
    message:
      'No session secret configured (WEBSSH2_SESSION_SECRET env var or session.secret in ' +
      'config.json); generated a random secret. Sessions will not survive restarts and will ' +
      'not be shared across replicas. Set WEBSSH2_SESSION_SECRET in production.',
    context: {
      status: 'failure',
      reason: 'session_secret_not_configured'
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit generated session secret warning log:', result.error)
  }
}

export type ProcessErrorKind = 'uncaught_exception' | 'unhandled_rejection'

export function logProcessError(kind: ProcessErrorKind, error: unknown, action: string): void {
  const normalized = error instanceof Error ? error : new Error(String(error))
  const result = defaultStructuredLogger.error({
    event: 'process_error',
    message: `Process-level ${kind.replace('_', ' ')}; ${action}`,
    context: {
      status: 'failure',
      reason: kind
    },
    error: normalized
  })

  if (!result.ok) {
    console.error('Failed to emit process error log:', result.error)
    console.error(normalized)
  }
}

export function logError(message: string, error?: Error, context?: Partial<LogContext>): void {
  const structuredContext: LogContext = {
    status: 'failure',
    ...context
  }

  const structuredResult = defaultStructuredLogger.error({
    event: 'error',
    message,
    context: structuredContext,
    ...(error === undefined ? {} : { error })
  })

  if (!structuredResult.ok) {
    console.error('Failed to emit structured error log:', structuredResult.error)
  }

  console.error(message)
  if (error != null) {
    console.error(`ERROR: ${String(error)}`)
  }
}

export function applyLoggingConfiguration(logging?: LoggingConfig): void {
  defaultStructuredLogger = createStructuredLogger({
    namespace: logging?.namespace ?? 'webssh2:app',
    minimumLevel: logging?.minimumLevel ?? 'info',
    ...(logging?.controls === undefined ? {} : { controls: logging.controls }),
    transport: buildTransport({
      ...(logging === undefined ? {} : { loggingConfig: logging })
    })
  })
}

export { createStructuredLogger } from './logging/structured-logger.js'
export type { StructuredLogger, StructuredLoggerOptions, StructuredLoggerMetrics } from './logging/structured-logger.js'

interface BuildTransportOptions {
  readonly loggingConfig?: LoggingConfig
  readonly customTransport?: LogTransport
}

function buildTransport(options: BuildTransportOptions): LogTransport {
  const transports: LogTransport[] = []

  if (options.customTransport !== undefined) {
    transports.push(options.customTransport)
  }

  const stdoutTransport = createStdoutTransportIfEnabled(options.loggingConfig?.stdout)
  if (stdoutTransport !== undefined) {
    transports.push(stdoutTransport)
  }

  const syslogTransport = createSyslogTransportIfEnabled(options.loggingConfig?.syslog)
  if (syslogTransport !== undefined) {
    transports.push(syslogTransport)
  }

  if (transports.length === 0) {
    return createNoopTransport()
  }

  return createCompositeTransport(transports)
}

function createStdoutTransportIfEnabled(config: LoggingConfig['stdout'] | undefined): LogTransport | undefined {
  if (config?.enabled === false) {
    return undefined
  }

  let transport: LogTransport = createStdoutTransport()
  if (config?.minimumLevel !== undefined) {
    transport = createLevelFilteredTransport(transport, config.minimumLevel)
  }
  return transport
}

function createSyslogTransportIfEnabled(
  config: LoggingConfig['syslog'] | undefined
): LogTransport | undefined {
  if (config?.enabled !== true) {
    return undefined
  }

  if (config.host === undefined || config.port === undefined) {
    process.stderr.write('Syslog transport disabled: host and port are required\n')
    return undefined
  }

  const transportResult = createSyslogTransport({
    host: config.host,
    port: config.port,
    ...(config.appName === undefined ? {} : { appName: config.appName }),
    ...(config.enterpriseId === undefined ? {} : { enterpriseId: config.enterpriseId }),
    ...(config.bufferSize === undefined ? {} : { bufferSize: config.bufferSize }),
    ...(config.flushIntervalMs === undefined ? {} : { flushIntervalMs: config.flushIntervalMs }),
    ...(config.includeJson === undefined ? {} : { includeJson: config.includeJson }),
    ...(config.tls === undefined ? {} : { tls: config.tls })
  })

  if (transportResult.ok) {
    return transportResult.value
  }

  process.stderr.write(`Syslog transport disabled: ${transportResult.error.message}\n`)
  return undefined
}

function resolveNamespace(
  explicit: StructuredLoggerOptions['namespace'],
  loggingConfig: LoggingConfig | undefined
): string {
  if (explicit !== undefined) {
    return explicit
  }
  if (loggingConfig?.namespace !== undefined) {
    return loggingConfig.namespace
  }
  return 'webssh2:app'
}

function resolveMinimumLevel(
  explicit: StructuredLoggerOptions['minimumLevel'],
  loggingConfig: LoggingConfig | undefined
): StructuredLoggerOptions['minimumLevel'] {
  return explicit ?? loggingConfig?.minimumLevel
}

function resolveControls(
  explicit: StructuredLoggerOptions['controls'],
  loggingConfig: LoggingConfig | undefined
): StructuredLoggerOptions['controls'] {
  return explicit ?? loggingConfig?.controls
}
