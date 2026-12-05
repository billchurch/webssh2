// tests/unit/config/dns-config.vitest.ts
// dns.* limits: defaults, environment overrides and validation.

import { describe, expect, it } from 'vitest'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { createDefaultConfig, processConfig } from '../../../app/config/config-processor.js'
import type { Config } from '../../../app/types/config.js'
import { TEST_SESSION_SECRET_VALID } from '../../test-constants.js'

describe('dns config', () => {
  it('has defaults: 10 s per name, 5 s and 2 tries per query, 4 per client, 64 in total, 2 system lookups', () => {
    expect(createDefaultConfig(TEST_SESSION_SECRET_VALID).dns).toEqual({
      timeoutMs: 10_000,
      attemptTimeoutMs: 5_000,
      tries: 2,
      maxPerClient: 4,
      maxInFlight: 64,
      fallbackMaxInFlight: 2
    })
  })

  it('maps the WEBSSH2_DNS_* variables and validates the result', () => {
    const env = mapEnvironmentVariables({
      WEBSSH2_DNS_TIMEOUT_MS: '5000',
      WEBSSH2_DNS_ATTEMPT_TIMEOUT_MS: '1000',
      WEBSSH2_DNS_TRIES: '3',
      WEBSSH2_DNS_MAX_PER_CLIENT: '8',
      WEBSSH2_DNS_MAX_IN_FLIGHT: '128',
      WEBSSH2_DNS_FALLBACK_MAX_IN_FLIGHT: '4'
    })
    const result = processConfig(createDefaultConfig(TEST_SESSION_SECRET_VALID), undefined, env)
    expect(result.ok).toBe(true)
    expect(result.ok ? result.value.dns : undefined).toEqual({
      timeoutMs: 5000,
      attemptTimeoutMs: 1000,
      tries: 3,
      maxPerClient: 8,
      maxInFlight: 128,
      fallbackMaxInFlight: 4
    })
  })

  it('refuses a limit of zero', () => {
    const file = { dns: { maxPerClient: 0 } } as unknown as Partial<Config>
    const result = processConfig(createDefaultConfig(TEST_SESSION_SECRET_VALID), file)
    expect(result.ok).toBe(false)
  })
})
