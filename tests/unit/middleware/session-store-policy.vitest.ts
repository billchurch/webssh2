// tests/unit/middleware/session-store-policy.vitest.ts
// Pure decisions behind the session store's pools.

import { describe, it, expect } from 'vitest'
import {
  classifySession,
  computeTierExpiry,
  placeSession,
  resolveSessionStoreLimits,
  DEFAULT_SESSION_STORE_LIMITS,
  clientKeyFor,
  clientLimitsFor,
  networkLimitsFor,
} from '../../../app/middleware/session-store-policy.js'
import { TEST_IPS, TEST_SUBNETS } from '../../test-constants.js'
import { networkKeyFor } from '../../../app/utils/client-key.js'

const limits = resolveSessionStoreLimits({ provisionalTtlMs: 1000, maxSessionBytes: 100 })

describe('classifySession', () => {
  it('is established only when the login marker is exactly true', () => {
    expect(classifySession({ sshLoginVerified: true })).toBe('established')
    expect(classifySession({ sshLoginVerified: 'true' })).toBe('provisional')
    expect(classifySession({ sshCredentials: {} })).toBe('provisional')
    expect(classifySession(null)).toBe('provisional')
  })
})

describe('computeTierExpiry', () => {
  it('keeps the cookie expiry for established sessions', () => {
    expect(computeTierExpiry('established', 50_000, 0, limits)).toBe(50_000)
    expect(computeTierExpiry('established', null, 0, limits)).toBeNull()
  })

  it('caps provisional sessions at the provisional lifetime and the cookie', () => {
    expect(computeTierExpiry('provisional', 50_000, 0, limits)).toBe(1000)
    expect(computeTierExpiry('provisional', 500, 0, limits)).toBe(500)
    expect(computeTierExpiry('provisional', null, 0, limits)).toBe(1000)
  })
})

describe('placeSession', () => {
  it('refuses a session over the per-session byte limit', () => {
    const result = placeSession({ data: {}, bytes: 101, cookieExpiresAt: null, now: 0 }, limits)
    expect(result).toEqual({ ok: false, error: { reason: 'too-large', bytes: 101, limit: 100 } })
  })

  it('places a session in its tier', () => {
    const result = placeSession(
      { data: { sshLoginVerified: true }, bytes: 10, cookieExpiresAt: 5000, now: 0 },
      limits
    )
    expect(result).toEqual({
      ok: true,
      value: { tier: 'established', expiresAt: 5000, bytes: 10, client: null, network: null }
    })
  })

  it('records the client address of an established session only', () => {
    const established = placeSession(
      { data: { sshLoginVerified: true, sshLoginClient: TEST_IPS.PRIVATE_192 }, bytes: 10, cookieExpiresAt: null, now: 0 },
      limits
    )
    const provisional = placeSession(
      { data: { sshLoginClient: TEST_IPS.PRIVATE_192 }, bytes: 10, cookieExpiresAt: null, now: 0 },
      limits
    )
    expect(established.ok && established.value.client).toBe(TEST_IPS.PRIVATE_192)
    expect(provisional.ok && provisional.value.client).toBeNull()
  })
})

describe('clientLimitsFor', () => {
  it('caps established sessions per client, and nothing else', () => {
    expect(clientLimitsFor('established', DEFAULT_SESSION_STORE_LIMITS)).toEqual({
      maxCount: 1000,
      maxBytes: 8 * 1024 * 1024
    })
    expect(clientLimitsFor('provisional', DEFAULT_SESSION_STORE_LIMITS)).toBeNull()
  })
})

describe('resolveSessionStoreLimits', () => {
  it('uses the defaults and never goes below 1', () => {
    expect(resolveSessionStoreLimits()).toEqual(DEFAULT_SESSION_STORE_LIMITS)
    expect(resolveSessionStoreLimits({ maxProvisionalSessions: 0 }).maxProvisionalSessions).toBe(1)
  })
})

describe('networkLimitsFor', () => {
  it('caps established sessions per network, and nothing else', () => {
    expect(networkLimitsFor('established', DEFAULT_SESSION_STORE_LIMITS)).toEqual({
      maxCount: 2000,
      maxBytes: 16 * 1024 * 1024
    })
    expect(networkLimitsFor('provisional', DEFAULT_SESSION_STORE_LIMITS)).toBeNull()
  })
})

describe('networkKeyFor', () => {
  it('groups IPv4 by /24 and IPv6 by /48', () => {
    expect(networkKeyFor(TEST_IPS.PRIVATE_192_100)).toBe(TEST_SUBNETS.PRIVATE_192)
    expect(networkKeyFor(TEST_IPS.PRIVATE_192_101)).toBe(TEST_SUBNETS.PRIVATE_192)
    expect(networkKeyFor(TEST_IPS.PRIVATE_192_2_1)).toBe(TEST_SUBNETS.PRIVATE_192_2_24)
    expect(networkKeyFor(`::ffff:${TEST_IPS.PRIVATE_10}`)).toBe(TEST_SUBNETS.PRIVATE_10_24)
    expect(networkKeyFor(TEST_IPS.DOCUMENTATION_V6_SUBNET))
      .toBe(TEST_SUBNETS.DOCUMENTATION_V6_SUBNET_48)
    expect(networkKeyFor(TEST_IPS.DOCUMENTATION_V6_SUBNET_ALT))
      .toBe(TEST_SUBNETS.DOCUMENTATION_V6_SUBNET_ALT_48)
  })
})

describe('clientKeyFor', () => {
  it('keeps IPv4 addresses, also IPv4-mapped ones', () => {
    expect(clientKeyFor(TEST_IPS.PRIVATE_192)).toBe(TEST_IPS.PRIVATE_192)
    expect(clientKeyFor(`::ffff:${TEST_IPS.PRIVATE_192}`)).toBe(TEST_IPS.PRIVATE_192)
  })

  it('counts IPv6 addresses by their /64', () => {
    const key = clientKeyFor(TEST_IPS.DOCUMENTATION_V6)
    expect(key).toBe(TEST_SUBNETS.DOCUMENTATION_V6_CLIENT_KEY_64)
    expect(clientKeyFor(TEST_IPS.DOCUMENTATION_V6_ALT)).toBe(key)
    expect(clientKeyFor(TEST_IPS.DOCUMENTATION_V6_FFFF)).toBe(key)
    expect(clientKeyFor(TEST_IPS.DOCUMENTATION_V6_EXPANDED_UPPER)).toBe(key)
    expect(clientKeyFor(TEST_IPS.DOCUMENTATION_V6_SUBNET)).not.toBe(key)
    expect(clientKeyFor(TEST_IPS.LOCALHOST_V6)).toBe(TEST_SUBNETS.LOCALHOST_V6_CLIENT_KEY_64)
  })

  it('records the /64 of an established session', () => {
    const placed = placeSession(
      { data: { sshLoginVerified: true, sshLoginClient: TEST_IPS.DOCUMENTATION_V6_ALT }, bytes: 1, cookieExpiresAt: null, now: 0 },
      DEFAULT_SESSION_STORE_LIMITS
    )
    expect(placed.ok && placed.value.client).toBe(TEST_SUBNETS.DOCUMENTATION_V6_CLIENT_KEY_64)
  })
})
