// app/logging/log-sinks.ts
// Process-wide log sinks (stdout, syslog), shared by every logger

import { createStdoutTransport, type ClosableLogTransport, type LogTransport } from './stdout-transport.js'
import { createCompositeTransport, createNoopTransport } from './composite-transport.js'
import { createLevelFilteredTransport } from './transport-filters.js'
import { createSyslogTransport } from './syslog-transport.js'
import type { LoggingConfig } from '../types/config.js'
import type { Result } from '../types/result.js'
import { err, ok } from '../utils/result.js'

/**
 * Log sinks (stdout, syslog) built once per process for each sink
 * configuration and shared by every logger, including the one each socket
 * creates. A logger adds its namespace and context; it never owns a
 * connection. `shutdownLogSinks()` closes them.
 */
interface SharedSinks {
  readonly transport: LogTransport
  readonly closables: readonly ClosableLogTransport[]
}

const sharedSinks = new Map<string, SharedSinks>()

export interface BuildTransportOptions {
  readonly loggingConfig?: LoggingConfig
  readonly customTransport?: LogTransport
}

/**
 * Closes the shared log sinks (the syslog connection and its timers). Call
 * it once, when the server shuts down. A logger that writes afterwards has
 * its records dropped and counted; a logger created afterwards opens new
 * sinks.
 */
export function shutdownLogSinks(): Result<void> {
  let firstError: Error | undefined
  for (const sinks of sharedSinks.values()) {
    for (const closable of sinks.closables) {
      const result = closable.close()
      if (!result.ok && firstError === undefined) {
        firstError = result.error
      }
    }
  }
  sharedSinks.clear()
  return firstError === undefined ? ok(undefined) : err(firstError)
}

export function buildLogTransport(options: BuildTransportOptions): LogTransport {
  const shared = acquireSharedSinks(options.loggingConfig)
  if (options.customTransport === undefined) {
    return shared.transport
  }
  return createCompositeTransport([options.customTransport, shared.transport])
}

function acquireSharedSinks(loggingConfig: LoggingConfig | undefined): SharedSinks {
  const key = JSON.stringify({
    stdout: loggingConfig?.stdout ?? null,
    syslog: loggingConfig?.syslog ?? null
  })
  const existing = sharedSinks.get(key)
  if (existing !== undefined) {
    return existing
  }
  const created = createSinks(loggingConfig)
  sharedSinks.set(key, created)
  return created
}

function createSinks(loggingConfig: LoggingConfig | undefined): SharedSinks {
  const transports: LogTransport[] = []
  const closables: ClosableLogTransport[] = []

  const stdoutTransport = createStdoutTransportIfEnabled(loggingConfig?.stdout)
  if (stdoutTransport !== undefined) {
    transports.push(stdoutTransport)
  }

  const syslogTransport = createSyslogTransportIfEnabled(loggingConfig?.syslog)
  if (syslogTransport !== undefined) {
    transports.push(syslogTransport)
    closables.push(syslogTransport)
  }

  const transport = transports.length === 0
    ? createNoopTransport()
    : createCompositeTransport(transports)
  return { transport, closables }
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
): ClosableLogTransport | undefined {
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
