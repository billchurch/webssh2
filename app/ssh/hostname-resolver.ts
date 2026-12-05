// app/ssh/hostname-resolver.ts
// Async hostname resolution service for subnet validation

import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { isIP } from 'node:net'
import type { Result } from '../types/result.js'
import { createNamespacedDebug } from '../logger.js'
import { matchesSubnetEntry, parseIpv6Segments, parseSubnetEntry } from './subnet-entry.js'

const debug = createNamespacedDebug('ssh:hostname-resolver')

const IPV4_OCTET_MAX = 255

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
  return allowedSubnets.some((subnet) => {
    const entry = parseSubnetEntry(subnet)
    return entry.ok && matchesSubnetEntry(ip, entry.value)
  })
}

/**
 * Where to connect, once allowedSubnets has been checked
 *
 * - `allowed: true`: connect to `connectHost`. With subnet restrictions it
 *   is the resolved address that was checked, never the name, so the
 *   transport cannot resolve the name again to a different address.
 *   Without restrictions it is the host as given, and for a name
 *   `addresses` holds what it resolved to: the transport connects to those
 *   (trying each, as for any name) without resolving it again.
 * - `allowed: false`: no resolved address is in allowedSubnets.
 */
export type AllowedTarget =
  | { allowed: true; connectHost: string; addresses?: string[] }
  | { allowed: false; addresses: string[] }

export type HostResolver = (hostname: string) => Promise<Result<ResolvedHost>>

/**
 * Resolve a target once and choose the address to connect to.
 *
 * A name is resolved exactly once, here, through `resolve` (bounded by the
 * caller: app/ssh/bounded-resolver.ts); an IP literal never is. With
 * allowedSubnets set, the first resolved address (in the resolver's order)
 * that is in allowedSubnets is returned. A name that resolves to both
 * allowed and disallowed addresses connects to an allowed one.
 * IPv4-mapped IPv6 answers are checked and returned as IPv4. Without
 * allowedSubnets the host is returned with every address it resolved to.
 */
export const resolveAllowedTarget = async (
  host: string,
  allowedSubnets: string[] | undefined,
  resolve: HostResolver = resolveHostname
): Promise<Result<AllowedTarget>> => {
  const restricted = allowedSubnets !== undefined && allowedSubnets.length > 0
  if (!restricted && isIP(host) !== 0) {
    debug(`No subnet restrictions for ${host}`)
    return { ok: true, value: { allowed: true, connectHost: host } }
  }

  const resolveResult = await resolve(host)
  if (!resolveResult.ok) {
    return resolveResult
  }

  const { addresses } = resolveResult.value
  if (!restricted) {
    debug(`No subnet restrictions for ${host}; resolved once`)
    return { ok: true, value: { allowed: true, connectHost: host, addresses } }
  }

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
