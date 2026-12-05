// tests/unit/ssh/hostname-resolver.vitest.ts

import { describe, it, expect, vi } from 'vitest'
import {
  resolveHostname,
  isIpInSubnets,
  resolveAllowedTarget,
  unwrapIpv4Mapped,
  type HostResolver
} from '../../../app/ssh/hostname-resolver.js'
import * as dns from 'node:dns/promises'
import { TEST_IPS, TEST_SUBNETS, TEST_WILDCARDS } from '../../test-constants.js'

const resolverReturning = (...addresses: string[]): HostResolver =>
  vi.fn((hostname: string) =>
    Promise.resolve({ ok: true as const, value: { hostname, addresses } })
  )

// Mock the DNS module
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn()
}))

describe('hostname-resolver', () => {
  describe('resolveHostname', () => {
    it('should recognize IPv4 addresses', async () => {
      const result = await resolveHostname(TEST_IPS.PRIVATE_192_100)

      expect(result).toEqual({
        ok: true,
        value: {
          hostname: TEST_IPS.PRIVATE_192_100,
          addresses: [TEST_IPS.PRIVATE_192_100]
        }
      })
    })

    it('should recognize IPv6 addresses', async () => {
      const result = await resolveHostname(TEST_IPS.DOCUMENTATION_V6)

      expect(result).toEqual({
        ok: true,
        value: {
          hostname: TEST_IPS.DOCUMENTATION_V6,
          addresses: [TEST_IPS.DOCUMENTATION_V6]
        }
      })
    })

    it('should resolve hostnames to IP addresses', async () => {
      const mockLookup = vi.mocked(dns.lookup)
      mockLookup.mockResolvedValue([
        { address: TEST_IPS.PRIVATE_192, family: 4 }
      ])

      const result = await resolveHostname('example.com')

      expect(mockLookup).toHaveBeenCalledWith('example.com', { all: true })
      expect(result).toEqual({
        ok: true,
        value: {
          hostname: 'example.com',
          addresses: [TEST_IPS.PRIVATE_192]
        }
      })
    })

    it('should handle DNS resolution failures', async () => {
      const mockLookup = vi.mocked(dns.lookup)
      mockLookup.mockRejectedValue(new Error('ENOTFOUND'))

      const result = await resolveHostname('invalid.example.com')

      expect(result).toEqual({
        ok: false,
        error: new Error('DNS resolution failed for invalid.example.com: ENOTFOUND')
      })
    })
  })

  describe('isIpInSubnets', () => {
    it('should allow all IPs when no subnets specified', () => {
      const result = isIpInSubnets(TEST_IPS.PRIVATE_192_100, [])
      expect(result).toBe(true)
    })

    it('should match exact IP addresses', () => {
      const subnets = [TEST_IPS.PRIVATE_192_100, TEST_IPS.PRIVATE_10]

      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_100, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_101, subnets)).toBe(false)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_10, subnets)).toBe(true)
    })

    it('should match CIDR /24 notation', () => {
      const subnets = [TEST_SUBNETS.PRIVATE_192]

      expect(isIpInSubnets(TEST_IPS.PRIVATE_192, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_254, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_2_1, subnets)).toBe(false)
    })

    it('should match CIDR /16 notation', () => {
      const subnets = [TEST_SUBNETS.PRIVATE_192_16]

      expect(isIpInSubnets(TEST_IPS.PRIVATE_192, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_255_254, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_169_1_1, subnets)).toBe(false)
    })

    it('should match CIDR /8 notation', () => {
      const subnets = [TEST_SUBNETS.PRIVATE_10]

      expect(isIpInSubnets(TEST_IPS.PRIVATE_10, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_10_ALT, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_11_0_0_1, subnets)).toBe(false)
    })

    it('should match wildcard notation', () => {
      const subnets = [TEST_WILDCARDS.PRIVATE_192_ALL, TEST_WILDCARDS.PRIVATE_10_DOUBLE]

      expect(isIpInSubnets(TEST_IPS.PRIVATE_192, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_254, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_2_1, subnets)).toBe(false)

      expect(isIpInSubnets(TEST_IPS.PRIVATE_10, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_10_0_255_254, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_10_1_0_1, subnets)).toBe(false)
    })

    it('should handle mixed subnet formats', () => {
      const subnets = [TEST_IPS.PRIVATE_192_100, TEST_SUBNETS.PRIVATE_10_24, TEST_WILDCARDS.PRIVATE_172_ALL]

      expect(isIpInSubnets(TEST_IPS.PRIVATE_192_100, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_10_0_50, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_172, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PUBLIC_DNS, subnets)).toBe(false)
    })

    // IPv6 tests
    it('should match exact IPv6 addresses', () => {
      const subnets = [TEST_IPS.LOCALHOST_V6, TEST_IPS.DOCUMENTATION_V6]

      expect(isIpInSubnets(TEST_IPS.LOCALHOST_V6, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6_ALT, subnets)).toBe(false)
    })

    it('should match IPv6 CIDR /128 notation (single address)', () => {
      const subnets = [TEST_SUBNETS.LOCALHOST_V6]

      expect(isIpInSubnets(TEST_IPS.LOCALHOST_V6, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.LOCALHOST_V6_ALT, subnets)).toBe(false)
    })

    it('should match IPv6 CIDR /64 notation', () => {
      const subnets = [TEST_SUBNETS.DOCUMENTATION_V6_64]

      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6_FFFF, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6_DIFF, subnets)).toBe(false)
    })

    it('should match IPv6 CIDR /32 notation', () => {
      const subnets = [TEST_SUBNETS.DOCUMENTATION_V6]

      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6_SUBNET, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6_SUBNET_ALT, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6_DIFF, subnets)).toBe(false)
    })

    it('should handle mixed IPv4 and IPv6 subnets', () => {
      const subnets = [TEST_SUBNETS.LOCALHOST, TEST_SUBNETS.LOCALHOST_V6]

      expect(isIpInSubnets(TEST_IPS.LOCALHOST, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.LOCALHOST_100, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.LOCALHOST_V6, subnets)).toBe(true)
      expect(isIpInSubnets(TEST_IPS.PRIVATE_192, subnets)).toBe(false)
      expect(isIpInSubnets(TEST_IPS.LOCALHOST_V6_ALT, subnets)).toBe(false)
    })
  })

  describe('isIpInSubnets with IPv4-mapped IPv6 addresses', () => {
    it('checks a dotted ::ffff: address as IPv4', () => {
      expect(isIpInSubnets(`::ffff:${TEST_IPS.PRIVATE_10}`, [TEST_SUBNETS.PRIVATE_10])).toBe(true)
      expect(isIpInSubnets(`::ffff:${TEST_IPS.PUBLIC_DNS}`, [TEST_SUBNETS.PRIVATE_10])).toBe(false)
    })

    it('checks a hex ::ffff: address as IPv4', () => {
      // ::ffff:a00:1 is 10.0.0.1 and ::ffff:808:808 is 8.8.8.8
      expect(isIpInSubnets(TEST_IPS.MAPPED_HEX_PRIVATE_10, [TEST_SUBNETS.PRIVATE_10])).toBe(true)
      expect(isIpInSubnets(TEST_IPS.MAPPED_HEX_PUBLIC_DNS, [TEST_SUBNETS.PRIVATE_10])).toBe(false)
    })

    it('does not let an IPv6 rule admit an IPv4 address through its mapped form', () => {
      expect(isIpInSubnets(`::ffff:${TEST_IPS.PUBLIC_DNS}`, [TEST_SUBNETS.IPV4_MAPPED_V6])).toBe(false)
    })

    it('parses an embedded IPv4 tail in other IPv6 addresses', () => {
      // 64:ff9b::/96 (NAT64) with 10.0.0.1 or 8.8.8.8 embedded
      expect(isIpInSubnets(`${TEST_IPS.NAT64_PREFIX}${TEST_IPS.PRIVATE_10}`, [TEST_SUBNETS.NAT64_PRIVATE_10_V6])).toBe(true)
      expect(isIpInSubnets(`${TEST_IPS.NAT64_PREFIX}${TEST_IPS.PUBLIC_DNS}`, [TEST_SUBNETS.NAT64_PRIVATE_10_V6])).toBe(false)
    })

    it('ignores a zone id when matching', () => {
      expect(isIpInSubnets(TEST_IPS.LINK_LOCAL_V6_ZONE, [TEST_SUBNETS.LINK_LOCAL_V6])).toBe(true)
    })
  })

  describe('unwrapIpv4Mapped', () => {
    it('returns the IPv4 address inside a mapped address', () => {
      expect(unwrapIpv4Mapped(`::ffff:${TEST_IPS.LOCALHOST}`)).toBe(TEST_IPS.LOCALHOST)
      expect(unwrapIpv4Mapped(TEST_IPS.MAPPED_HEX_LOCALHOST_UPPER)).toBe(TEST_IPS.LOCALHOST)
    })

    it('leaves other addresses unchanged', () => {
      expect(unwrapIpv4Mapped(TEST_IPS.PRIVATE_10)).toBe(TEST_IPS.PRIVATE_10)
      expect(unwrapIpv4Mapped(TEST_IPS.DOCUMENTATION_V6)).toBe(TEST_IPS.DOCUMENTATION_V6)
      expect(unwrapIpv4Mapped('example.com')).toBe('example.com')
    })
  })

  describe('resolveAllowedTarget', () => {
    it('resolves a name once and returns it with its addresses when no subnets are set', async () => {
      const resolve = resolverReturning(TEST_IPS.PUBLIC_DNS)

      expect(await resolveAllowedTarget('example.com', undefined, resolve)).toEqual({
        ok: true,
        value: { allowed: true, connectHost: 'example.com', addresses: [TEST_IPS.PUBLIC_DNS] }
      })
      expect(await resolveAllowedTarget('example.com', [], resolve)).toEqual({
        ok: true,
        value: { allowed: true, connectHost: 'example.com', addresses: [TEST_IPS.PUBLIC_DNS] }
      })
      expect(resolve).toHaveBeenCalledTimes(2)
    })

    it('returns an IP literal unchanged, without resolving, when no subnets are set', async () => {
      const resolve = resolverReturning(TEST_IPS.PUBLIC_DNS)

      expect(await resolveAllowedTarget(TEST_IPS.PRIVATE_10, undefined, resolve)).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.PRIVATE_10 }
      })
      expect(resolve).not.toHaveBeenCalled()
    })

    it('fails without subnets when the name cannot be resolved', async () => {
      const resolve = vi.fn(() => Promise.resolve({ ok: false as const, error: new Error('nope') }))

      const result = await resolveAllowedTarget('example.com', undefined, resolve)

      expect(result.ok).toBe(false)
    })

    it('returns the resolved address when every answer is allowed', async () => {
      const resolve = resolverReturning(TEST_IPS.PRIVATE_192_100, TEST_IPS.PRIVATE_192_101)

      const result = await resolveAllowedTarget('example.com', [TEST_SUBNETS.PRIVATE_192], resolve)

      expect(result).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.PRIVATE_192_100 }
      })
      expect(resolve).toHaveBeenCalledTimes(1)
    })

    it('returns the first allowed address when answers are mixed', async () => {
      const resolve = resolverReturning(TEST_IPS.PUBLIC_DNS, TEST_IPS.PRIVATE_192_101)

      const result = await resolveAllowedTarget('example.com', [TEST_SUBNETS.PRIVATE_192], resolve)

      expect(result).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.PRIVATE_192_101 }
      })
    })

    it('refuses when no answer is allowed', async () => {
      const resolve = resolverReturning(TEST_IPS.PUBLIC_DNS)

      const result = await resolveAllowedTarget('example.com', [TEST_SUBNETS.PRIVATE_192], resolve)

      expect(result).toEqual({
        ok: true,
        value: { allowed: false, addresses: [TEST_IPS.PUBLIC_DNS] }
      })
    })

    it('returns an IPv4-mapped answer as IPv4', async () => {
      const resolve = resolverReturning(`::ffff:${TEST_IPS.PRIVATE_192_100}`)

      const result = await resolveAllowedTarget('example.com', [TEST_SUBNETS.PRIVATE_192], resolve)

      expect(result).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.PRIVATE_192_100 }
      })
    })

    it('returns an allowed IPv6 answer', async () => {
      const resolve = resolverReturning(TEST_IPS.DOCUMENTATION_V6_DIFF, TEST_IPS.DOCUMENTATION_V6)

      const result = await resolveAllowedTarget(
        'example.com',
        [TEST_SUBNETS.DOCUMENTATION_V6],
        resolve
      )

      expect(result).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.DOCUMENTATION_V6 }
      })
    })

    it('ignores an answer that is not an IP address', async () => {
      const resolve = resolverReturning('allowed.example.com', TEST_IPS.PUBLIC_DNS)

      const result = await resolveAllowedTarget(
        'example.com',
        ['allowed.example.com', TEST_SUBNETS.PRIVATE_192],
        resolve
      )

      expect(result).toEqual({
        ok: true,
        value: { allowed: false, addresses: ['allowed.example.com', TEST_IPS.PUBLIC_DNS] }
      })
    })

    it('checks IP literals with the default resolver, without a lookup', async () => {
      const mockLookup = vi.mocked(dns.lookup)
      mockLookup.mockClear()

      const allowed = await resolveAllowedTarget(TEST_IPS.PRIVATE_192_100, [TEST_SUBNETS.PRIVATE_192])
      const refused = await resolveAllowedTarget(TEST_IPS.PRIVATE_192_2_100, [TEST_SUBNETS.PRIVATE_192])

      expect(allowed).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.PRIVATE_192_100 }
      })
      expect(refused).toEqual({
        ok: true,
        value: { allowed: false, addresses: [TEST_IPS.PRIVATE_192_2_100] }
      })
      expect(mockLookup).not.toHaveBeenCalled()
    })

    it('resolves names with the default resolver', async () => {
      const mockLookup = vi.mocked(dns.lookup)
      mockLookup.mockResolvedValue([{ address: TEST_IPS.PRIVATE_192, family: 4 }])

      const result = await resolveAllowedTarget('example.com', [TEST_SUBNETS.PRIVATE_192])

      expect(mockLookup).toHaveBeenCalledWith('example.com', { all: true })
      expect(result).toEqual({
        ok: true,
        value: { allowed: true, connectHost: TEST_IPS.PRIVATE_192 }
      })
    })

    it('returns the resolution error', async () => {
      const mockLookup = vi.mocked(dns.lookup)
      mockLookup.mockRejectedValue(new Error('ENOTFOUND'))

      const result = await resolveAllowedTarget('invalid.example.com', [TEST_SUBNETS.PRIVATE_192])

      expect(result).toEqual({
        ok: false,
        error: new Error('DNS resolution failed for invalid.example.com: ENOTFOUND')
      })
    })
  })
})
