// server
// app/logger.ts

import type { AlgorithmAuditConfigWarning } from './config/env-mapper.js'
import createDebug, { type Debugger } from 'debug'
import { installDebugEscaping } from './logging/debug-escaping.js'
import {
  createStructuredLogger,
  type StructuredLoggerOptions,
  type StructuredLogger
} from './logging/structured-logger.js'
import { buildLogTransport as buildTransport, shutdownLogSinks } from './logging/log-sinks.js'
import { createRateLimitBucketStore } from './logging/rate-limit-store.js'
import type { Result } from './types/result.js'
import type { LogContext } from './logging/log-context.js'
import type { Config, LoggingConfig } from './types/config.js'
import type { SecurityPostureWarning } from './security-posture.js'
import type { ExtractedCspReport } from './security/csp-report.js'
import type { HttpRequestErrorRecord } from './middleware/error-handler.middleware.js'

/**
 * Rate-limit buckets for `logging.controls.rateLimit`, shared by every
 * logger and keyed by rule and client address, so that a new socket does not
 * start with a new allowance. Bounded (least recently used entries go first).
 */
const sharedRateLimitStore = createRateLimitBucketStore()

let defaultStructuredLogger = createStructuredLogger({
  namespace: 'webssh2:app',
  minimumLevel: 'info',
  rateLimitStore: sharedRateLimitStore
})

export interface AppStructuredLoggerOptions extends StructuredLoggerOptions {
  readonly config?: Config
}

// Every debug instance in the process, whichever module made it, writes
// its arguments escaped
installDebugEscaping(createDebug)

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
    rateLimitStore: options.rateLimitStore ?? sharedRateLimitStore,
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

export interface AllowedSubnetsConfigWarning {
  readonly reason: string
}

export function logAllowedSubnetsConfigWarning(warning: AllowedSubnetsConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'allowed_subnets_config_invalid',
    message: 'allowedSubnets entry rejected',
    context: {
      status: 'failure',
      reason: warning.reason
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit allowedSubnets config warning log:', result.error)
  }
}

export interface BooleanEnvConfigWarning {
  readonly source: string
  readonly reason: string
}

export function logBooleanEnvConfigWarning(warning: BooleanEnvConfigWarning): void {
  const result = defaultStructuredLogger.warn({
    event: 'env_boolean_invalid',
    message: 'Boolean environment variable not recognised; keeping the configured or default value',
    context: {
      status: 'failure',
      reason: warning.reason
    },
    data: {
      source: warning.source
    }
  })

  if (!result.ok) {
    console.warn('Failed to emit boolean env warning log:', result.error)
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

/**
 * One record for a request that failed before or in a route (a malformed
 * body or URL, say): no stack, bounded text, and only the structured logger
 */
export function logHttpRequestError(record: HttpRequestErrorRecord): void {
  const entry = {
    event: 'error',
    message: `HTTP request failed: ${record.errorName}`,
    context: {
      status: 'failure',
      reason: record.detail === '' ? record.errorName : record.detail,
      ...(record.clientIp === undefined ? {} : { clientIp: record.clientIp })
    },
    data: {
      statusCode: record.statusCode,
      method: record.method,
      path: record.path
    }
  } as const
  // A malformed request is the client's error; anything else is ours
  const result = record.statusCode >= 500
    ? defaultStructuredLogger.error(entry)
    : defaultStructuredLogger.warn(entry)

  if (!result.ok) {
    console.warn('Failed to emit HTTP request error log:', result.error.message)
  }
}

export function applyLoggingConfiguration(logging?: LoggingConfig): void {
  defaultStructuredLogger = createStructuredLogger({
    namespace: logging?.namespace ?? 'webssh2:app',
    minimumLevel: logging?.minimumLevel ?? 'info',
    ...(logging?.controls === undefined ? {} : { controls: logging.controls }),
    rateLimitStore: sharedRateLimitStore,
    transport: buildTransport({
      ...(logging === undefined ? {} : { loggingConfig: logging })
    })
  })
}

/**
 * Closes the process's log sinks (the syslog connection and its timers) and
 * clears the shared rate-limit state. Call it once, when the server shuts
 * down.
 */
export function shutdownLogging(): Result<void> {
  sharedRateLimitStore.clear()
  return shutdownLogSinks()
}

export { createStructuredLogger } from './logging/structured-logger.js'
export type { StructuredLogger, StructuredLoggerOptions, StructuredLoggerMetrics } from './logging/structured-logger.js'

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
