import { describe, expect, it } from 'vitest'
import {
  createLoggingControlState,
  createRateLimitBucketKey,
  evaluateLoggingControls,
  MAX_RATE_LIMIT_SCOPE_LENGTH,
  type LoggingControlDecision,
  type LoggingControlState
} from '../../../app/services/logging/controls.js'
import { createRateLimitBucketStore } from '../../../app/logging/rate-limit-store.js'
import type { LoggingControlsConfig } from '../../../app/types/config.js'
import { TEST_IPS } from '../../test-constants.js'

/** Stores the decision's bucket, as the logger does, and returns the next state. */
const applyDecision = (decision: LoggingControlDecision): LoggingControlState => {
  const buckets = decision.updatedState.rateLimitBuckets
  if (decision.bucketUpdate !== undefined && buckets instanceof Map) {
    buckets.set(decision.bucketUpdate.key, decision.bucketUpdate.bucket)
  }
  return decision.updatedState
}

describe('evaluateLoggingControls', () => {
  it('permits events when controls are not configured', () => {
    const initial = createLoggingControlState()

    const decision = evaluateLoggingControls({
      event: 'auth_attempt',
      nowMs: 0,
      state: initial
    })

    expect(decision.allow).toBe(true)
    expect(decision.reason).toBeUndefined()
    expect(decision.updatedState.metrics.published).toBe(1)
    expect(initial.metrics.published).toBe(0)
  })

  it('drops events when default sampling rate is zero', () => {
    const config: LoggingControlsConfig = {
      sampling: { defaultSampleRate: 0 }
    }
    const initial = createLoggingControlState()

    const decision = evaluateLoggingControls({
      event: 'session_start',
      nowMs: 0,
      state: initial,
      config,
      random: () => 0.75
    })

    expect(decision.allow).toBe(false)
    expect(decision.reason).toBe('sampling')
    expect(decision.details?.samplingRate).toBe(0)
    expect(decision.updatedState.metrics.droppedBySampling).toBe(1)
    expect(initial.metrics.droppedBySampling).toBe(0)
  })

  it('applies event specific sampling rules before wildcard rules', () => {
    const config: LoggingControlsConfig = {
      sampling: {
        defaultSampleRate: 1,
        rules: [
          { target: '*', sampleRate: 1 },
          { target: 'ssh_command', sampleRate: 0 }
        ]
      }
    }
    const initial = createLoggingControlState()

    const decision = evaluateLoggingControls({
      event: 'ssh_command',
      nowMs: 0,
      state: initial,
      config,
      random: () => 0.1
    })

    expect(decision.allow).toBe(false)
    expect(decision.reason).toBe('sampling')
    expect(decision.details?.samplingRate).toBe(0)
  })

  it('enforces rate limit rules with shared wildcard bucket', () => {
    const config: LoggingControlsConfig = {
      rateLimit: {
        rules: [{ target: '*', limit: 2, intervalMs: 1_000 }]
      }
    }
    let current = createLoggingControlState()

    const first = evaluateLoggingControls({
      event: 'auth_success',
      nowMs: 0,
      state: current,
      config,
      random: () => 0.5
    })
    expect(first.allow).toBe(true)
    current = applyDecision(first)

    const second = evaluateLoggingControls({
      event: 'auth_failure',
      nowMs: 100,
      state: current,
      config,
      random: () => 0.5
    })
    expect(second.allow).toBe(true)
    current = applyDecision(second)

    const third = evaluateLoggingControls({
      event: 'session_end',
      nowMs: 200,
      state: current,
      config,
      random: () => 0.5
    })

    expect(third.allow).toBe(false)
    expect(third.reason).toBe('rate_limit')
    expect(third.updatedState.metrics.droppedByRateLimit).toBe(1)

    const afterCooldown = evaluateLoggingControls({
      event: 'session_start',
      nowMs: 1_200,
      state: applyDecision(third),
      config,
      random: () => 0.5
    })

    expect(afterCooldown.allow).toBe(true)
    expect(afterCooldown.updatedState.metrics.published).toBe(3)
  })

  it('drops csp_violation beyond the configured limit within the interval', () => {
    const config: LoggingControlsConfig = {
      rateLimit: { rules: [{ target: 'csp_violation', limit: 2, intervalMs: 60000 }] }
    }
    let state = createLoggingControlState()
    const run = (): boolean => {
      const d = evaluateLoggingControls({ event: 'csp_violation', nowMs: 1000, config, state })
      state = applyDecision(d)
      return d.allow
    }
    expect(run()).toBe(true)
    expect(run()).toBe(true)
    expect(run()).toBe(false) // 3rd within interval dropped
  })

  it('treats rate limit rules independently per event when specified', () => {
    const config: LoggingControlsConfig = {
      rateLimit: {
        rules: [
          { target: 'auth_attempt', limit: 1, intervalMs: 1_000 },
          { target: 'ssh_command', limit: 1, intervalMs: 1_000 }
        ]
      }
    }
    let current = createLoggingControlState()

    const first = evaluateLoggingControls({
      event: 'auth_attempt',
      nowMs: 0,
      state: current,
      config,
      random: () => 0.3
    })
    expect(first.allow).toBe(true)
    current = applyDecision(first)

    const second = evaluateLoggingControls({
      event: 'ssh_command',
      nowMs: 100,
      state: current,
      config,
      random: () => 0.3
    })
    expect(second.allow).toBe(true)
    current = applyDecision(second)

    const third = evaluateLoggingControls({
      event: 'auth_attempt',
      nowMs: 200,
      state: current,
      config,
      random: () => 0.3
    })

    expect(third.allow).toBe(false)
    expect(third.reason).toBe('rate_limit')

    const authAfterInterval = evaluateLoggingControls({
      event: 'auth_attempt',
      nowMs: 1_200,
      state: applyDecision(third),
      config,
      random: () => 0.3
    })

    expect(authAfterInterval.allow).toBe(true)
  })

  it('does not write buckets itself: the caller stores the returned update', () => {
    const config: LoggingControlsConfig = {
      rateLimit: { rules: [{ target: 'auth_attempt', limit: 1, intervalMs: 1_000 }] }
    }
    const initial = createLoggingControlState()

    const decision = evaluateLoggingControls({ event: 'auth_attempt', nowMs: 0, state: initial, config })

    expect(decision.allow).toBe(true)
    expect(decision.bucketUpdate).toEqual({
      key: 'auth_attempt',
      bucket: { tokens: 0, lastRefillMs: 0 }
    })
    expect(initial.rateLimitBuckets.get('auth_attempt')).toBeUndefined()
  })
})

describe('rate-limit bucket keying', () => {
  const config: LoggingControlsConfig = {
    rateLimit: { rules: [{ target: 'session_init', limit: 2, intervalMs: 60_000 }] }
  }

  const store = createRateLimitBucketStore()
  const evaluate = (scope: string | undefined): boolean => {
    const decision = evaluateLoggingControls({
      event: 'session_init',
      nowMs: 1_000,
      config,
      state: { rateLimitBuckets: store, metrics: createLoggingControlState().metrics },
      ...(scope === undefined ? {} : { scope })
    })
    if (decision.bucketUpdate !== undefined) {
      store.set(decision.bucketUpdate.key, decision.bucketUpdate.bucket)
    }
    return decision.allow
  }

  it('keys a bucket by rule and client address', () => {
    expect(createRateLimitBucketKey('session_init', TEST_IPS.PRIVATE_10)).toBe(
      `session_init|${TEST_IPS.PRIVATE_10}`
    )
    expect(createRateLimitBucketKey('*', undefined)).toBe('*')
    expect(createRateLimitBucketKey('*', '')).toBe('*')
  })

  it('truncates an over-long scope so a key stays small', () => {
    const key = createRateLimitBucketKey('error', 'x'.repeat(10_000))
    expect(key).toHaveLength('error|'.length + MAX_RATE_LIMIT_SCOPE_LENGTH)
  })

  it('keeps one allowance per client across every evaluation that shares the store', () => {
    store.clear()
    // Three "sockets" from one address: the third event is over the limit
    const fromOneClient = [0, 1, 2].map(() => evaluate(TEST_IPS.PRIVATE_10))
    expect(fromOneClient).toEqual([true, true, false])

    // Another address has its own allowance; events without one share a bucket
    expect(evaluate(TEST_IPS.PRIVATE_192)).toBe(true)
    expect(evaluate(undefined)).toBe(true)
    expect(store.size()).toBe(3)
  })
})
