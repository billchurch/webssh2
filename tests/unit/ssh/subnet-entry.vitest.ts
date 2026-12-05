// tests/unit/ssh/subnet-entry.vitest.ts
// allowedSubnets entries: /0, malformed entries and config-load validation

import { describe, it, expect } from 'vitest'
import { isIpInSubnets } from '../../../app/ssh/hostname-resolver.js'
import {
  allowAllFamily,
  normalizeAllowedSubnets,
  parseSubnetEntry
} from '../../../app/ssh/subnet-entry.js'
import {
  TEST_IPS,
  TEST_MALFORMED_SUBNETS,
  TEST_SUBNETS,
  TEST_V6_EMBEDDED_V4_SUBNET,
  TEST_WILDCARDS
} from '../../test-constants.js'

const SETTING = 'ssh.allowedSubnets'
const MALFORMED = Object.values(TEST_MALFORMED_SUBNETS)
const ALL_WILDCARD = '*.*.*.*'

describe('allowedSubnets /0 entries', () => {
  it('matches every IPv4 address with 0.0.0.0/0', () => {
    for (const ip of [TEST_IPS.ANY, TEST_IPS.PUBLIC_DNS, TEST_IPS.PRIVATE_10, TEST_IPS.NONROUTABLE]) {
      expect(isIpInSubnets(ip, [TEST_SUBNETS.ANY])).toBe(true)
    }
  })

  it('matches every IPv6 address with ::/0', () => {
    for (const ip of [TEST_IPS.LOCALHOST_V6, TEST_IPS.DOCUMENTATION_V6]) {
      expect(isIpInSubnets(ip, [TEST_SUBNETS.ANY_V6])).toBe(true)
    }
  })

  it('keeps each /0 to its own family', () => {
    expect(isIpInSubnets(TEST_IPS.DOCUMENTATION_V6, [TEST_SUBNETS.ANY])).toBe(false)
    expect(isIpInSubnets(TEST_IPS.PUBLIC_DNS, [TEST_SUBNETS.ANY_V6])).toBe(false)
  })

  it('names the family a /0 or all-wildcard entry opens', () => {
    expect(allowAllFamily(TEST_SUBNETS.ANY)).toBe('IPv4')
    expect(allowAllFamily(ALL_WILDCARD)).toBe('IPv4')
    expect(allowAllFamily(TEST_SUBNETS.ANY_V6)).toBe('IPv6')
    expect(allowAllFamily(TEST_SUBNETS.PRIVATE_10)).toBeUndefined()
    expect(allowAllFamily(TEST_MALFORMED_SUBNETS.THREE_OCTETS)).toBeUndefined()
  })
})

describe('malformed allowedSubnets entries', () => {
  it.each(MALFORMED)('does not parse %s', (entry) => {
    expect(parseSubnetEntry(entry).ok).toBe(false)
  })

  it.each(MALFORMED)('never matches an address with %s', (entry) => {
    for (const ip of [TEST_IPS.ANY, TEST_IPS.PRIVATE_10, TEST_IPS.PRIVATE_172, TEST_IPS.PUBLIC_DNS]) {
      expect(isIpInSubnets(ip, [entry])).toBe(false)
    }
  })

  it('treats an IPv6 entry with an IPv4 tail as IPv6', () => {
    expect(parseSubnetEntry(TEST_V6_EMBEDDED_V4_SUBNET).ok).toBe(true)
    expect(isIpInSubnets(TEST_IPS.ANY, [TEST_V6_EMBEDDED_V4_SUBNET])).toBe(false)
    expect(isIpInSubnets(TEST_IPS.PRIVATE_10, [TEST_V6_EMBEDDED_V4_SUBNET])).toBe(false)
  })

  it('still matches through the valid entries beside a malformed one', () => {
    const subnets = [TEST_MALFORMED_SUBNETS.THREE_OCTETS, TEST_SUBNETS.PRIVATE_10]
    expect(isIpInSubnets(TEST_IPS.PRIVATE_10, subnets)).toBe(true)
    expect(isIpInSubnets(TEST_IPS.ANY, subnets)).toBe(false)
  })

  it('parses every documented form', () => {
    for (const entry of [
      TEST_SUBNETS.PRIVATE_10,
      TEST_SUBNETS.DOCUMENTATION_V6,
      TEST_IPS.PRIVATE_192_100,
      TEST_IPS.DOCUMENTATION_V6,
      TEST_WILDCARDS.PRIVATE_10_DOUBLE
    ]) {
      expect(parseSubnetEntry(entry).ok).toBe(true)
    }
  })
})

describe('normalizeAllowedSubnets', () => {
  it('drops a malformed entry with a warning naming it and keeps the rest', () => {
    const result = normalizeAllowedSubnets(SETTING, [
      TEST_SUBNETS.PRIVATE_10,
      TEST_MALFORMED_SUBNETS.THREE_OCTETS
    ])
    expect(result.subnets).toEqual([TEST_SUBNETS.PRIVATE_10])
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain(SETTING)
    expect(result.warnings[0]).toContain(TEST_MALFORMED_SUBNETS.THREE_OCTETS)
  })

  it('fails closed when no entry is valid: nothing matches and it says so', () => {
    const result = normalizeAllowedSubnets(SETTING, [TEST_MALFORMED_SUBNETS.THREE_OCTETS])
    expect(result.subnets.length).toBeGreaterThan(0)
    expect(result.warnings.at(-1)).toContain('no target is allowed')
    expect(isIpInSubnets(TEST_IPS.ANY, result.subnets)).toBe(false)
    expect(isIpInSubnets(TEST_IPS.PRIVATE_172, result.subnets)).toBe(false)
  })

  it('drops blank entries silently and trims the rest', () => {
    const result = normalizeAllowedSubnets(SETTING, ['', ` ${TEST_SUBNETS.PRIVATE_10} `])
    expect(result).toEqual({ subnets: [TEST_SUBNETS.PRIVATE_10], warnings: [] })
  })

  it('fails closed on a list of blank entries', () => {
    const result = normalizeAllowedSubnets(SETTING, ['', ' '])
    expect(result.subnets.length).toBeGreaterThan(0)
    expect(result.warnings.at(-1)).toContain('no target is allowed')
    expect(isIpInSubnets(TEST_IPS.PRIVATE_10, result.subnets)).toBe(false)
  })

  it('leaves an empty list empty', () => {
    expect(normalizeAllowedSubnets(SETTING, [])).toEqual({ subnets: [], warnings: [] })
  })
})
