// tests/unit/logging/rate-limit-store.vitest.ts
// Rate-limit state is kept once per process, keyed by rule and client
// address, and bounded: a new logger (one per socket) does not reset it.

import { describe, expect, it } from 'vitest'
import { createRateLimitBucketStore } from '../../../app/logging/rate-limit-store.js'
import { createStructuredLogger } from '../../../app/logging/structured-logger.js'
import type { LogTransport } from '../../../app/logging/stdout-transport.js'
import type { LoggingControlsConfig } from '../../../app/types/config.js'
import { ok } from '../../../app/utils/result.js'
import { TEST_IPS } from '../../test-constants.js'

const bucket = { tokens: 1, lastRefillMs: 0 }

describe('createRateLimitBucketStore', () => {
  it('evicts the least recently used bucket beyond its capacity', () => {
    const store = createRateLimitBucketStore(2)
    store.set('a', bucket)
    store.set('b', bucket)
    store.get('a')
    store.set('c', bucket)

    expect(store.size()).toBe(2)
    expect(store.get('a')).toBeDefined()
    expect(store.get('b')).toBeUndefined()
    expect(store.get('c')).toBeDefined()
  })

  it('stays bounded however many keys are written', () => {
    const store = createRateLimitBucketStore(100)
    for (let i = 0; i < 10_000; i += 1) {
      store.set(`session_init|client-${i}`, bucket)
    }
    expect(store.size()).toBe(100)
  })

  it('falls back to the default capacity for an invalid one', () => {
    const store = createRateLimitBucketStore(0)
    store.set('a', bucket)
    expect(store.get('a')).toEqual(bucket)
  })
})

const createCountingTransport = (): { transport: LogTransport; count: () => number } => {
  let published = 0
  return {
    transport: {
      publish: () => {
        published += 1
        return ok(undefined)
      },
      flush: () => ok(undefined)
    },
    count: () => published
  }
}

const clock = (): Date => new Date('2025-01-01T00:00:00.000Z')

describe('structured loggers sharing a rate-limit store', () => {
  const controls: LoggingControlsConfig = {
    rateLimit: { rules: [{ target: 'session_init', limit: 2, intervalMs: 60_000 }] }
  }

  it('keeps the allowance of a client across loggers (one per socket)', () => {
    const store = createRateLimitBucketStore()
    const sink = createCountingTransport()

    for (let socket = 0; socket < 10; socket += 1) {
      const logger = createStructuredLogger({
        transport: sink.transport,
        controls,
        clock,
        rateLimitStore: store
      })
      logger.info({ event: 'session_init', context: { clientIp: TEST_IPS.PRIVATE_10 } })
    }

    expect(sink.count()).toBe(2)
  })

  it('gives each client address its own allowance', () => {
    const store = createRateLimitBucketStore()
    const sink = createCountingTransport()
    const logger = createStructuredLogger({ transport: sink.transport, controls, clock, rateLimitStore: store })

    for (const clientIp of [TEST_IPS.PRIVATE_10, TEST_IPS.PRIVATE_192, TEST_IPS.PRIVATE_172]) {
      for (let i = 0; i < 5; i += 1) {
        logger.info({ event: 'session_init', context: { clientIp } })
      }
    }

    expect(sink.count()).toBe(6)
    expect(logger.snapshotMetrics().droppedByRateLimit).toBe(9)
  })

  it('does not clear a shared store when one logger is reconfigured', () => {
    const store = createRateLimitBucketStore()
    const sink = createCountingTransport()
    const first = createStructuredLogger({ transport: sink.transport, controls, clock, rateLimitStore: store })
    first.info({ event: 'session_init', context: { clientIp: TEST_IPS.PRIVATE_10 } })

    first.updateControls(controls)

    expect(store.size()).toBe(1)
  })

  it('without a shared store, each logger keeps its own state', () => {
    const sink = createCountingTransport()
    for (let socket = 0; socket < 3; socket += 1) {
      const logger = createStructuredLogger({ transport: sink.transport, controls, clock })
      for (let i = 0; i < 5; i += 1) {
        logger.info({ event: 'session_init', context: { clientIp: TEST_IPS.PRIVATE_10 } })
      }
    }
    expect(sink.count()).toBe(6)
  })
})
