// app/ssh/subnet-entry.ts
// Parse and match ssh.allowedSubnets / telnet.allowedSubnets entries

import { isIP } from 'node:net'
import type { Result } from '../types/result.js'

const IPV4_MAX_PREFIX = 32
const IPV6_MAX_PREFIX = 128
const IPV4_FULL_MASK = 0xFFFFFFFF
const IPV4_OCTET_MAX = 255
const IPV4_OCTET_COUNT = 4
const IPV6_SEGMENT_COUNT = 8
const IPV6_SEGMENT_BITS = 16
const IPV6_SEGMENT_MAX_VALUE = 0xFFFF
const WILDCARD = '*'
// A prefix is one to three decimal digits and nothing else
const PREFIX_PATTERN = /^\d{1,3}$/

/**
 * One allowedSubnets entry, parsed. An exact address is a /32 or /128
 * entry; `a.b.*.*` is an IPv4 wildcard whose `null` octets match anything.
 */
export type SubnetEntry =
  | { readonly kind: 'ipv4'; readonly base: number; readonly prefix: number }
  | { readonly kind: 'ipv6'; readonly segments: readonly number[]; readonly prefix: number }
  | { readonly kind: 'ipv4-wildcard'; readonly octets: ReadonlyArray<number | null> }

/**
 * An IPv4 dotted quad as an unsigned 32-bit integer, or null when the text
 * is not exactly an IPv4 address
 * @pure
 */
const ipv4ToInt = (addr: string): number | null => {
  if (isIP(addr) !== 4) {
    return null
  }
  return addr
    .split('.')
    .reduce((acc, octet) => ((acc << 8) | Number.parseInt(octet, 10)) >>> 0, 0)
}

const hexSegments = (part: string): number[] =>
  part === '' ? [] : part.split(':').map(segment => Number.parseInt(segment, 16))

const ipv4TailSegments = (tail: string): number[] | null => {
  const value = ipv4ToInt(tail)
  return value === null ? null : [value >>> IPV6_SEGMENT_BITS, value & IPV6_SEGMENT_MAX_VALUE]
}

/**
 * Parse an IPv6 address (optionally with a zone id or an embedded IPv4
 * tail) into its eight 16-bit segments, or null if it is not IPv6
 * @pure
 */
export const parseIpv6Segments = (addr: string): number[] | null => {
  const withoutZone = addr.split('%')[0] ?? ''
  if (isIP(withoutZone) !== 6) {
    return null
  }

  let text = withoutZone.toLowerCase()
  let ipv4Tail: number[] = []
  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    ipv4Tail = ipv4TailSegments(tail) ?? []
    text = text.slice(0, lastColon + 1)
    if (!text.endsWith('::')) {
      text = text.slice(0, -1)
    }
  }

  const [head = '', rest] = text.split('::')
  const headSegments = hexSegments(head)
  const tailSegments = [...hexSegments(rest ?? ''), ...ipv4Tail]
  const missing = rest === undefined
    ? 0
    : IPV6_SEGMENT_COUNT - headSegments.length - tailSegments.length
  const segments = [...headSegments, ...Array.from({ length: missing }, () => 0), ...tailSegments]
  return segments.length === IPV6_SEGMENT_COUNT ? segments : null
}

const parseAddress = (base: string, prefix: number | undefined): Result<SubnetEntry, string> => {
  if (base.includes('%')) {
    return { ok: false, error: 'a zone id is not allowed in a subnet' }
  }
  const ipv4 = ipv4ToInt(base)
  if (ipv4 !== null) {
    const bits = prefix ?? IPV4_MAX_PREFIX
    return bits > IPV4_MAX_PREFIX
      ? { ok: false, error: `the IPv4 prefix must be 0 to ${IPV4_MAX_PREFIX}` }
      : { ok: true, value: { kind: 'ipv4', base: ipv4, prefix: bits } }
  }
  const segments = parseIpv6Segments(base)
  if (segments !== null) {
    const bits = prefix ?? IPV6_MAX_PREFIX
    return bits > IPV6_MAX_PREFIX
      ? { ok: false, error: `the IPv6 prefix must be 0 to ${IPV6_MAX_PREFIX}` }
      : { ok: true, value: { kind: 'ipv6', segments, prefix: bits } }
  }
  return { ok: false, error: 'not an IPv4 or IPv6 address' }
}

const parseCidr = (entry: string): Result<SubnetEntry, string> => {
  const parts = entry.split('/')
  const [base = '', prefixText = ''] = parts
  if (parts.length !== 2 || !PREFIX_PATTERN.test(prefixText)) {
    return { ok: false, error: 'the prefix after "/" must be a whole number' }
  }
  return parseAddress(base, Number.parseInt(prefixText, 10))
}

const parseWildcardOctet = (octet: string): number | null | undefined => {
  if (octet === WILDCARD) {
    return null
  }
  const value = Number.parseInt(octet, 10)
  // String(value) === octet rejects signs, spaces and leading zeros
  return String(value) === octet && value <= IPV4_OCTET_MAX ? value : undefined
}

const parseWildcard = (entry: string): Result<SubnetEntry, string> => {
  const parts = entry.split('.')
  const octets = parts
    .map(parseWildcardOctet)
    .filter((octet): octet is number | null => octet !== undefined)
  const valid = parts.length === IPV4_OCTET_COUNT && octets.length === IPV4_OCTET_COUNT
  return valid
    ? { ok: true, value: { kind: 'ipv4-wildcard', octets } }
    : { ok: false, error: 'a wildcard must be four octets, each a number from 0 to 255 or "*"' }
}

/**
 * Parse one allowedSubnets entry: an address, `address/prefix` (IPv4 or
 * IPv6) or an IPv4 wildcard such as `10.0.*.*`. Anything else is an error,
 * so a malformed entry never matches an address.
 * @pure
 */
export const parseSubnetEntry = (raw: string): Result<SubnetEntry, string> => {
  const entry = raw.trim()
  if (entry === '') {
    return { ok: false, error: 'empty entry' }
  }
  if (entry.includes('/')) {
    return parseCidr(entry)
  }
  if (entry.includes(WILDCARD)) {
    return parseWildcard(entry)
  }
  return parseAddress(entry, undefined)
}

const ipv4MaskFor = (prefix: number): number =>
  prefix === 0 ? 0 : (IPV4_FULL_MASK << (IPV4_MAX_PREFIX - prefix)) >>> 0

const ipv6MatchesMask = (
  ip: readonly number[],
  subnet: readonly number[],
  mask: number
): boolean => {
  for (const [index, ipValue] of ip.entries()) {
    const bitsChecked = index * IPV6_SEGMENT_BITS
    if (bitsChecked >= mask) {
      break
    }

    const subnetValue = subnet.at(index) ?? 0
    const bitsToCheck = Math.min(IPV6_SEGMENT_BITS, mask - bitsChecked)
    const bitMask = (IPV6_SEGMENT_MAX_VALUE << (IPV6_SEGMENT_BITS - bitsToCheck)) & IPV6_SEGMENT_MAX_VALUE

    if ((ipValue & bitMask) !== (subnetValue & bitMask)) {
      return false
    }
  }
  return true
}

const matchesWildcard = (ip: string, octets: ReadonlyArray<number | null>): boolean => {
  if (ipv4ToInt(ip) === null) {
    return false
  }
  const ipOctets = ip.split('.').map(octet => Number.parseInt(octet, 10))
  return octets.every((octet, index) => octet === null || octet === ipOctets.at(index))
}

/**
 * Check one IP address against a parsed entry. IPv4 entries match only
 * IPv4 addresses and IPv6 entries only IPv6 addresses.
 * @pure
 */
export const matchesSubnetEntry = (ip: string, entry: SubnetEntry): boolean => {
  switch (entry.kind) {
    case 'ipv4': {
      const value = ipv4ToInt(ip)
      const mask = ipv4MaskFor(entry.prefix)
      return value !== null && ((value & mask) >>> 0) === ((entry.base & mask) >>> 0)
    }
    case 'ipv6': {
      const segments = parseIpv6Segments(ip)
      return segments !== null && ipv6MatchesMask(segments, entry.segments, entry.prefix)
    }
    case 'ipv4-wildcard':
      return matchesWildcard(ip, entry.octets)
    default: {
      const unhandled: never = entry
      return unhandled
    }
  }
}

/**
 * The address family an entry opens completely (`0.0.0.0/0`, `*.*.*.*`,
 * `::/0`), or undefined when it restricts its family
 * @pure
 */
export const allowAllFamily = (raw: string): 'IPv4' | 'IPv6' | undefined => {
  const parsed = parseSubnetEntry(raw)
  if (!parsed.ok) {
    return undefined
  }
  const entry = parsed.value
  switch (entry.kind) {
    case 'ipv4':
      return entry.prefix === 0 ? 'IPv4' : undefined
    case 'ipv6':
      return entry.prefix === 0 ? 'IPv6' : undefined
    case 'ipv4-wildcard':
      return entry.octets.every(octet => octet === null) ? 'IPv4' : undefined
    default: {
      const unhandled: never = entry
      return unhandled
    }
  }
}

/** The allowedSubnets list to use, plus one warning per problem found */
export interface AllowedSubnetsParseResult {
  readonly subnets: string[]
  readonly warnings: string[]
}

/**
 * Validate an allowedSubnets list when the config loads. Blank entries are
 * dropped; an entry that does not parse is dropped with a warning, and the
 * server never stops over it (ADR 0002). A non-empty list that keeps no
 * valid entry (blank entries included) fails closed: the entries are kept
 * as they are, and since none parses, every connection is refused.
 * @pure
 */
export const normalizeAllowedSubnets = (
  setting: string,
  raw: readonly string[]
): AllowedSubnetsParseResult => {
  const entries = raw.map(entry => entry.trim()).filter(entry => entry !== '')
  const subnets: string[] = []
  const warnings: string[] = []
  for (const entry of entries) {
    const parsed = parseSubnetEntry(entry)
    if (parsed.ok) {
      subnets.push(entry)
    } else {
      warnings.push(`${setting}: dropped entry ${JSON.stringify(entry.slice(0, 64))}: ${parsed.error}`)
    }
  }
  // Blank entries count here: a list that was written but holds nothing
  // valid must never turn into an empty, unrestricted one
  if (raw.length > 0 && subnets.length === 0) {
    warnings.push(`${setting}: no valid entries; no target is allowed until it is fixed`)
    return { subnets: raw.map(entry => entry.trim()), warnings }
  }
  return { subnets, warnings }
}
