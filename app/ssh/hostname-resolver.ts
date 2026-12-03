// app/ssh/hostname-resolver.ts
// Async hostname resolution service for subnet validation

import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { isIP } from 'node:net'
import type { Result } from '../types/result.js'
import { createNamespacedDebug } from '../logger.js'

const debug = createNamespacedDebug('ssh:hostname-resolver')

// IPv4 CIDR constants
const IPV4_MAX_MASK_BITS = 32
const IPV4_FULL_MASK = 0xFFFFFFFF
const IPV4_OCTET_MAX = 255
const IPV4_OCTET_COUNT = 4

// IPv6 CIDR constants
const IPV6_MAX_MASK_BITS = 128
const IPV6_SEGMENT_COUNT = 8
const IPV6_SEGMENT_BITS = 16
const IPV6_SEGMENT_MAX_VALUE = 0xFFFF

export interface ResolvedHost {
  hostname: string
  addresses: string[]
}

/**
 * Resolve hostname to IP addresses
 * Performs async DNS lookup
 */
export const resolveHostname = async (
  hostname: string
): Promise<Result<ResolvedHost>> => {
  try {
    debug(`Resolving hostname: ${hostname}`)

    const ipVersion = isIP(hostname)

    if (ipVersion === 4 || ipVersion === 6) {
      debug(`${hostname} is already an IP address`)
      return {
        ok: true,
        value: {
          hostname,
          addresses: [hostname]
        }
      }
    }

    // Perform DNS lookup
    const lookupResult = await lookup(hostname, { all: true })
    const entries: Array<LookupAddress | string> = Array.isArray(lookupResult)
      ? lookupResult
      : [lookupResult]

    const addresses = entries
      .map((entry) => {
        if (typeof entry === 'string') {
          return entry
        }
        return entry.address
      })
      .filter((address): address is string => typeof address === 'string' && address !== '')

    if (addresses.length === 0) {
      return {
        ok: false,
        error: new Error(`No DNS records found for ${hostname}`)
      }
    }

    debug(`Resolved ${hostname} to ${addresses.join(', ')}`)

    return {
      ok: true,
      value: {
        hostname,
        addresses
      }
    }
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : 'Failed to resolve hostname'

    debug(`Failed to resolve ${hostname}: ${message}`)

    return {
      ok: false,
      error: new Error(`DNS resolution failed for ${hostname}: ${message}`)
    }
  }
}

/**
 * Check if an IPv4 address matches a subnet in CIDR notation
 */
const isIpv4InCidr = (ip: string, subnet: string): boolean => {
  const [subnetBase, maskStr] = subnet.split('/')
  if (subnetBase === undefined || maskStr === undefined) {
    return false
  }

  const mask = Number.parseInt(maskStr, 10)
  if (Number.isNaN(mask) || mask < 0 || mask > IPV4_MAX_MASK_BITS) {
    return false
  }

  // Convert IP addresses to 32-bit integers
  const ipToInt = (addr: string): number => {
    const parts = addr.split('.')
    if (parts.length !== IPV4_OCTET_COUNT) {
      return 0
    }
    return parts.reduce((acc, part, i) => {
      const num = Number.parseInt(part, 10)
      if (Number.isNaN(num) || num < 0 || num > IPV4_OCTET_MAX) {
        return 0
      }
      return acc + (num << (8 * (3 - i)))
    }, 0)
  }

  const ipInt = ipToInt(ip)
  const subnetInt = ipToInt(subnetBase)
  const maskBits = (IPV4_FULL_MASK << (IPV4_MAX_MASK_BITS - mask)) >>> 0

  return (ipInt & maskBits) === (subnetInt & maskBits)
}

/**
 * Parse an IPv4 dotted quad into its two 16-bit IPv6 segments
 */
const ipv4ToSegments = (addr: string): number[] | null => {
  if (isIP(addr) !== 4) {
    return null
  }
  const [a = 0, b = 0, c = 0, d = 0] = addr.split('.').map(octet => Number.parseInt(octet, 10))
  return [(a << 8) | b, (c << 8) | d]
}

const hexSegments = (part: string): number[] =>
  part === '' ? [] : part.split(':').map(segment => Number.parseInt(segment, 16))

/**
 * Parse an IPv6 address (optionally with a zone id or an embedded IPv4
 * tail) into its eight 16-bit segments, or null if it is not IPv6
 */
const parseIpv6Segments = (addr: string): number[] | null => {
  const withoutZone = addr.split('%')[0] ?? ''
  if (isIP(withoutZone) !== 6) {
    return null
  }

  let text = withoutZone.toLowerCase()
  let ipv4Tail: number[] = []
  const lastColon = text.lastIndexOf(':')
  const tail = text.slice(lastColon + 1)
  if (tail.includes('.')) {
    ipv4Tail = ipv4ToSegments(tail) ?? []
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

// ::ffff:0:0/96, written as its first six segments
const IPV4_MAPPED_PREFIX = '0:0:0:0:0:65535'

/**
 * Return the IPv4 address inside an IPv4-mapped IPv6 address
 * (::ffff:a.b.c.d or ::ffff:XXXX:XXXX), or the address unchanged.
 * A socket connects such an address over IPv4, so it is checked as IPv4.
 */
export const unwrapIpv4Mapped = (ip: string): string => {
  const segments = parseIpv6Segments(ip)
  if (segments === null) {
    return ip
  }
  const [s0, s1, s2, s3, s4, s5, high = 0, low = 0] = segments
  if ([s0, s1, s2, s3, s4, s5].join(':') !== IPV4_MAPPED_PREFIX) {
    return ip
  }
  return [high >> 8, high & IPV4_OCTET_MAX, low >> 8, low & IPV4_OCTET_MAX].join('.')
}

/**
 * Check if an IPv6 address matches a subnet in CIDR notation
 */
const isIpv6InCidr = (ip: string, subnet: string): boolean => {
  const [subnetBase, maskStr] = subnet.split('/')
  if (subnetBase === undefined || maskStr === undefined) {
    return false
  }

  const mask = Number.parseInt(maskStr, 10)
  if (Number.isNaN(mask) || mask < 0 || mask > IPV6_MAX_MASK_BITS) {
    return false
  }

  const ipSegments = parseIpv6Segments(ip)
  const subnetSegments = parseIpv6Segments(subnetBase)
  if (ipSegments === null || subnetSegments === null) {
    return false
  }
  return ipv6MatchesMask(ipSegments, subnetSegments, mask)
}

const ipv6MatchesMask = (ip: number[], subnet: number[], mask: number): boolean => {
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

/**
 * Check if IP matches exact subnet
 */
const matchesExactIp = (ip: string, subnet: string): boolean => {
  return subnet === ip
}

/**
 * Check if IPv4 matches wildcard notation
 */
const matchesIpv4Wildcard = (ip: string, subnet: string): boolean => {
  if (!subnet.includes('*')) {
    return false
  }

  const ipOctets = ip.split('.')
  const subnetOctets = subnet.split('.')
  if (ipOctets.length !== 4 || subnetOctets.length !== 4) {
    return false
  }

  const ipOctetMap = new Map(ipOctets.entries())

  for (const [index, subnetOctet] of subnetOctets.entries()) {
    if (subnetOctet === '*') {
      continue
    }

    const ipOctet = ipOctetMap.get(index)
    if (ipOctet == null || subnetOctet !== ipOctet) {
      return false
    }
  }

  return true
}

/**
 * Check if IP matches CIDR subnet
 */
const matchesCidrSubnet = (
  ip: string,
  subnet: string,
  isIpv4: boolean,
  isIpv6: boolean
): boolean => {
  if (!subnet.includes('/')) {
    return false
  }

  if (isIpv4 && subnet.includes('.')) {
    return isIpv4InCidr(ip, subnet)
  }

  if (isIpv6 && subnet.includes(':')) {
    return isIpv6InCidr(ip, subnet)
  }

  return false
}

/**
 * Determine IP version
 */
const getIpVersion = (ip: string): { isIpv4: boolean; isIpv6: boolean } => {
  const version = isIP(ip)
  return {
    isIpv4: version === 4,
    isIpv6: version === 6
  }
}

/**
 * Check if an IP address is in allowed subnets
 * Pure function for IP validation
 */
export const isIpInSubnets = (
  address: string,
  allowedSubnets: string[]
): boolean => {
  if (allowedSubnets.length === 0) {
    return true // No restrictions
  }

  const ip = unwrapIpv4Mapped(address)
  const { isIpv4, isIpv6 } = getIpVersion(ip)

  for (const subnet of allowedSubnets) {
    if (matchesExactIp(ip, subnet)) {
      return true
    }

    if (matchesCidrSubnet(ip, subnet, isIpv4, isIpv6)) {
      return true
    }

    if (isIpv4 && matchesIpv4Wildcard(ip, subnet)) {
      return true
    }
  }

  return false
}

/**
 * Where to connect, once allowedSubnets has been checked
 *
 * - `allowed: true`: connect to `connectHost`. With subnet restrictions it
 *   is the resolved address that was checked, never the name, so the
 *   transport cannot resolve the name again to a different address.
 *   Without restrictions it is the host as given.
 * - `allowed: false`: no resolved address is in allowedSubnets.
 */
export type AllowedTarget =
  | { allowed: true; connectHost: string }
  | { allowed: false; addresses: string[] }

export type HostResolver = (hostname: string) => Promise<Result<ResolvedHost>>

/**
 * Resolve a target once and choose the address to connect to.
 *
 * With allowedSubnets set, the host is resolved once and the first
 * resolved address (in the resolver's order) that is in allowedSubnets is
 * returned. A name that resolves to both allowed and disallowed addresses
 * connects to an allowed one. IPv4-mapped IPv6 answers are checked and
 * returned as IPv4. Without allowedSubnets nothing is resolved and the
 * host is returned unchanged for the transport to resolve.
 */
export const resolveAllowedTarget = async (
  host: string,
  allowedSubnets: string[] | undefined,
  resolve: HostResolver = resolveHostname
): Promise<Result<AllowedTarget>> => {
  if (allowedSubnets === undefined || allowedSubnets.length === 0) {
    debug(`No subnet restrictions for ${host}`)
    return { ok: true, value: { allowed: true, connectHost: host } }
  }

  const resolveResult = await resolve(host)
  if (!resolveResult.ok) {
    return resolveResult
  }

  const { addresses } = resolveResult.value
  const allowedAddress = addresses
    .map(unwrapIpv4Mapped)
    .find(ip => isIP(ip) !== 0 && isIpInSubnets(ip, allowedSubnets))

  if (allowedAddress === undefined) {
    debug(`${host} (${addresses.join(', ')}) is not in allowed subnets`)
    return { ok: true, value: { allowed: false, addresses } }
  }

  debug(`${host} (${allowedAddress}) is in allowed subnets`)
  return { ok: true, value: { allowed: true, connectHost: allowedAddress } }
}
