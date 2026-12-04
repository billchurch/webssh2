// app/logging/structured-logger.ts
// High-level structured logger used by application code

import { formatStructuredLog, type FormatStructuredLogOptions } from './formatter.js'
import type { StructuredLogInput } from './structured-log.js'
import { shouldLog, type LogLevel } from './levels.js'
import type { Result } from '../types/result.js'
import { err, ok } from '../utils/result.js'
import {
  createStdoutTransport,
  type LogTransport,
  TransportBackpressureError
} from './stdout-transport.js'
import type { LoggingControlsConfig } from '../types/config.js'
import {
  evaluateLoggingControls,
  type LoggingControlMetrics,
  type LoggingControlState,
  type RateLimitBucketUpdate
} from '../services/logging/controls.js'
import { createRateLimitBucketStore, type RateLimitBucketStore } from './rate-limit-store.js'

export interface StructuredLoggerOptions {
  readonly minimumLevel?: LogLevel
  readonly namespace?: string
  readonly transport?: LogTransport
  readonly clock?: () => Date
  readonly controls?: LoggingControlsConfig
  readonly random?: () => number
  /**
   * Rate-limit buckets. Pass the process-wide store so that limits hold
   * across loggers (one per socket); by default the logger keeps its own.
   */
  readonly rateLimitStore?: RateLimitBucketStore
}

export interface StructuredLoggerMetrics {
  readonly published: number
  readonly droppedBySampling: number
  readonly droppedByRateLimit: number
  readonly droppedByQueue: number
  readonly lastError?: Error
}

export interface StructuredLogger {
  log(entry: StructuredLogInput): Result<void>
  debug(entry: Omit<StructuredLogInput, 'level'>): Result<void>
  info(entry: Omit<StructuredLogInput, 'level'>): Result<void>
  warn(entry: Omit<StructuredLogInput, 'level'>): Result<void>
  error(entry: Omit<StructuredLogInput, 'level'>): Result<void>
  flush(): Result<void>
  updateControls(config: LoggingControlsConfig | undefined): void
  snapshotMetrics(): StructuredLoggerMetrics
}

const DEFAULT_MINIMUM_LEVEL: LogLevel = 'info'

const INITIAL_METRICS: LoggingControlMetrics = {
  published: 0,
  droppedBySampling: 0,
  droppedByRateLimit: 0
}

export function createStructuredLogger(options: StructuredLoggerOptions = {}): StructuredLogger {
  const minimumLevel = options.minimumLevel ?? DEFAULT_MINIMUM_LEVEL
  const transport = options.transport ?? createStdoutTransport()
  const randomFn = options.random ?? Math.random
  let controlsConfig = options.controls
  const ownsRateLimitStore = options.rateLimitStore === undefined
  const rateLimitStore = options.rateLimitStore ?? createRateLimitBucketStore()
  let metrics: LoggingControlMetrics = INITIAL_METRICS
  let queueDropCount = 0
  let lastPublishError: Error | undefined

  const baseClock = options.clock ?? (() => new Date())

  const log = (entry: StructuredLogInput): Result<void> => {
    if (shouldLog(entry.level, minimumLevel) === false) {
      return ok(undefined)
    }

    const preparation = prepareLogEntry({
      entry,
      controls: controlsConfig,
      state: { rateLimitBuckets: rateLimitStore, metrics },
      random: randomFn,
      clock: baseClock,
      ...(options.namespace === undefined ? {} : { namespace: options.namespace })
    })

    if (preparation.ok === false) {
      return err(preparation.error)
    }

    const prepared = preparation.value
    metrics = prepared.state.metrics
    storeBucket(rateLimitStore, prepared.bucketUpdate)

    if (prepared.skip === true || prepared.payload === undefined) {
      return ok(undefined)
    }

    return publish(prepared.payload)
  }

  const publish = (payload: string): Result<void> => {
    const publishResult = transport.publish(payload)
    if (publishResult.ok) {
      lastPublishError = undefined
      return ok(undefined)
    }
    lastPublishError = publishResult.error
    if (publishResult.error instanceof TransportBackpressureError) {
      queueDropCount += 1
      metrics = rollbackPublished(metrics)
      return ok(undefined)
    }
    return err(publishResult.error)
  }

  const flush = (): Result<void> => transport.flush()

  const updateControls = (config: LoggingControlsConfig | undefined): void => {
    controlsConfig = config
    metrics = INITIAL_METRICS
    // A shared store is not this logger's to reset
    if (ownsRateLimitStore) {
      rateLimitStore.clear()
    }
  }

  const snapshotMetrics = (): StructuredLoggerMetrics => ({
    published: metrics.published,
    droppedBySampling: metrics.droppedBySampling,
    droppedByRateLimit: metrics.droppedByRateLimit,
    droppedByQueue: queueDropCount,
    ...(lastPublishError === undefined ? {} : { lastError: lastPublishError })
  })

  return {
    log,
    debug: (entry) => log({ ...entry, level: 'debug' }),
    info: (entry) => log({ ...entry, level: 'info' }),
    warn: (entry) => log({ ...entry, level: 'warn' }),
    error: (entry) => log({ ...entry, level: 'error' }),
    flush,
    updateControls,
    snapshotMetrics
  }
}

function storeBucket(store: RateLimitBucketStore, update: RateLimitBucketUpdate | undefined): void {
  if (update !== undefined) {
    store.set(update.key, update.bucket)
  }
}

function rollbackPublished(metrics: LoggingControlMetrics): LoggingControlMetrics {
  return {
    published: metrics.published > 0 ? metrics.published - 1 : 0,
    droppedBySampling: metrics.droppedBySampling,
    droppedByRateLimit: metrics.droppedByRateLimit
  }
}

interface PreparedLogEntry {
  readonly skip: boolean
  readonly payload?: string
  readonly state: LoggingControlState
  readonly bucketUpdate?: RateLimitBucketUpdate
}

interface PrepareLogEntryOptions {
  readonly entry: StructuredLogInput
  readonly controls: LoggingControlsConfig | undefined
  readonly state: LoggingControlState
  readonly random: () => number
  readonly clock: () => Date
  readonly namespace?: string
}

function prepareLogEntry(options: PrepareLogEntryOptions): Result<PreparedLogEntry> {
  const now = options.clock()
  const timestamp = now.getTime()
  if (Number.isNaN(timestamp)) {
    return err(new Error('Clock produced invalid date'))
  }

  const decision = evaluateLoggingControls({
    event: options.entry.event,
    nowMs: timestamp,
    ...(options.controls === undefined ? {} : { config: options.controls }),
    state: options.state,
    random: options.random,
    ...(options.entry.context?.clientIp === undefined
      ? {}
      : { scope: options.entry.context.clientIp })
  })

  const updatedState = decision.updatedState
  const bucketUpdate = decision.bucketUpdate === undefined ? {} : { bucketUpdate: decision.bucketUpdate }
  if (decision.allow === false) {
    return ok({ skip: true, state: updatedState, ...bucketUpdate })
  }

  const formatOptions: FormatStructuredLogOptions = {
    clock: () => now,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace })
  }

  const formatted = formatStructuredLog(options.entry, formatOptions)
  if (formatted.ok === false) {
    return err(formatted.error)
  }

  return ok({ skip: false, payload: formatted.value, state: updatedState, ...bucketUpdate })
}
