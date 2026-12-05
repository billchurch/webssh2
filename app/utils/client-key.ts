// app/utils/client-key.ts
// Keys that group a client's resources: by address, and by network.

import { BlockList, isIP } from 'node:net'

const IPV4_MAPPED_PREFIX = '::ffff:'
const IPV6_PREFIX_GROUPS = 4

/**
 * The key one client's sessions are counted under: an IPv4 address as it
 * is (also when written IPv4-mapped), and an IPv6 address by its /64
 * prefix, since one host or site is routinely handed a whole /64 and could
 * otherwise use a new address for every login. Pure function.
 */
export function clientKeyFor(address: string): string {
  const lower = address.toLowerCase()
  if (lower.startsWith(IPV4_MAPPED_PREFIX) && isIP(lower.slice(IPV4_MAPPED_PREFIX.length)) === 4) {
    return lower.slice(IPV4_MAPPED_PREFIX.length)
  }
  if (isIP(lower) !== 6) {
    return lower
  }
  return `${expandIpv6(lower).slice(0, IPV6_PREFIX_GROUPS).join(':')}::/64`
}

/** The eight groups of an IPv6 address, `::` expanded, without zone */
function expandIpv6(address: string): string[] {
  const [withoutZone = address] = address.split('%')
  const [head = '', tail] = withoutZone.split('::')
  const headGroups = head === '' ? [] : head.split(':')
  const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':')
  const missing = Math.max(0, 8 - headGroups.length - tailGroups.length)
  return [...headGroups, ...Array.from({ length: missing }, () => '0'), ...tailGroups].map(
    (group) => group.replace(/^0+(?=.)/, '')
  )
}

const IPV6_NETWORK_GROUPS = 3

/**
 * The network a client address belongs to, for limits that one operator
 * with a block of addresses should share: an IPv4 address by its /24, an
 * IPv6 address by its /48. Anything else is its own network. Pure function.
 */
export function networkKeyFor(address: string): string {
  const key = clientKeyFor(address)
  if (isIP(key) === 4) {
    return `${key.split('.').slice(0, 3).join('.')}.0/24`
  }
  const lower = address.toLowerCase()
  if (isIP(lower) === 6) {
    return `${expandIpv6(lower).slice(0, IPV6_NETWORK_GROUPS).join(':')}::/48`
  }
  return key
}

// The standard loopback, RFC 1918, link-local and ULA ranges: classified,
// never connected to
/* eslint-disable sonarjs/no-hardcoded-ip -- address ranges for classification, not endpoints */
const LOCAL_RANGES: ReadonlyArray<readonly [string, number, 'ipv4' | 'ipv6']> = [
  ['127.0.0.0', 8, 'ipv4'], //NOSONAR
  ['10.0.0.0', 8, 'ipv4'], //NOSONAR
  ['172.16.0.0', 12, 'ipv4'], //NOSONAR
  ['192.168.0.0', 16, 'ipv4'], //NOSONAR
  ['169.254.0.0', 16, 'ipv4'], //NOSONAR
  ['::1', 128, 'ipv6'], //NOSONAR
  ['fc00::', 7, 'ipv6'], //NOSONAR
  ['fe80::', 10, 'ipv6'] //NOSONAR
]
/* eslint-enable sonarjs/no-hardcoded-ip */

const LOCAL_ADDRESSES = (() => {
  const list = new BlockList()
  for (const [network, prefix, family] of LOCAL_RANGES) {
    list.addSubnet(network, prefix, family)
  }
  return list
})()

/**
 * Whether an address is loopback, private (RFC 1918), unique local (IPv6
 * ULA) or link-local, written plain or IPv4-mapped: where a reverse proxy
 * in front of the gateway usually connects from. Pure function.
 */
export function isLocalOrPrivateAddress(address: string): boolean {
  const lower = address.toLowerCase().split('%')[0] ?? ''
  const unmapped = lower.startsWith(IPV4_MAPPED_PREFIX) ? lower.slice(IPV4_MAPPED_PREFIX.length) : lower
  const family = isIP(unmapped)
  if (family === 0) {
    return false
  }
  return LOCAL_ADDRESSES.check(unmapped, family === 4 ? 'ipv4' : 'ipv6')
}
