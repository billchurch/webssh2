// app/services/host-key/host-key-decision.ts
// Pure host-key decisions: classify a presented key against the keys stored
// for a host, and order host-key algorithms so stored types are negotiated
// first.

/**
 * One key stored for a host:port
 */
export interface StoredKeyEntry {
  readonly algorithm: string
  readonly key: string
}

/**
 * Why a presented key is a mismatch:
 * - `key-changed`: a key of the same type is stored, with other key data
 * - `type-not-stored`: keys are stored for the host, none of the presented type
 */
export type HostKeyMismatchReason = 'key-changed' | 'type-not-stored'

/**
 * The verdict for one presented key
 */
export type HostKeyDecision =
  | { readonly status: 'trusted'; readonly storedKey: string; readonly storedAlgorithm: string }
  | {
    readonly status: 'mismatch'
    readonly reason: HostKeyMismatchReason
    readonly storedKey: string
    readonly storedAlgorithm: string
  }
  | { readonly status: 'unknown' }

/**
 * Host-key signature algorithms that use a key of another type name.
 * RSA keys are always `ssh-rsa` on the wire, whichever signature is used.
 */
const SIGNATURE_KEY_TYPES: ReadonlyMap<string, string> = new Map([
  ['rsa-sha2-256', 'ssh-rsa'],
  ['rsa-sha2-512', 'ssh-rsa'],
])

/**
 * The key type a host-key algorithm (or stored algorithm name) stands for.
 * `rsa-sha2-256` and `rsa-sha2-512` are `ssh-rsa`; every other name is its
 * own type.
 */
export function hostKeyType(algorithm: string): string {
  return SIGNATURE_KEY_TYPES.get(algorithm) ?? algorithm
}

/**
 * Normalize a host name for comparison: ASCII lower case, without IPv6
 * brackets or a trailing dot. Host names are case-insensitive, and
 * `Example.COM.` and `example.com` reach the same server.
 */
export function normalizeHostName(host: string): string {
  let start = 0
  let end = host.length
  while (start < end && host.charAt(start) === '[') {
    start += 1
  }
  while (end > start && (host.charAt(end - 1) === ']' || host.charAt(end - 1) === '.')) {
    end -= 1
  }
  return host.slice(start, end).replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase())
}

/**
 * Decide what a presented key is, given every key stored for its host:port.
 *
 * The decision is per host, not per key type: when any key is stored for
 * the host, a presented key that matches none of them is a mismatch, also
 * when no key of its type is stored. Only a host with no stored key at all
 * is unknown.
 *
 * @param stored - Every key stored for the host:port
 * @param algorithm - The presented key's type (from the key blob)
 * @param presentedKey - The presented key, base64-encoded
 */
export function decideHostKey(
  stored: readonly StoredKeyEntry[],
  algorithm: string,
  presentedKey: string
): HostKeyDecision {
  const first = stored[0]
  if (first === undefined) {
    return { status: 'unknown' }
  }

  const presentedType = hostKeyType(algorithm)
  const sameType = stored.filter((entry) => hostKeyType(entry.algorithm) === presentedType)
  const match = sameType.find((entry) => entry.key === presentedKey)
  if (match !== undefined) {
    return { status: 'trusted', storedKey: match.key, storedAlgorithm: match.algorithm }
  }

  const sameTypeEntry = sameType[0]
  if (sameTypeEntry !== undefined) {
    return {
      status: 'mismatch',
      reason: 'key-changed',
      storedKey: sameTypeEntry.key,
      storedAlgorithm: sameTypeEntry.algorithm,
    }
  }

  return {
    status: 'mismatch',
    reason: 'type-not-stored',
    storedKey: first.key,
    storedAlgorithm: first.algorithm,
  }
}

/**
 * Order host-key algorithms so that those whose key type is stored for the
 * host come first, each group keeping its configured order. Nothing is added
 * or removed. SSH negotiates the first algorithm in the client's list that
 * the server supports, so a server that still has a stored key type
 * presents that key.
 *
 * @param offered - The configured host-key algorithms, in preference order
 * @param storedAlgorithms - The algorithms of the keys stored for the host
 */
export function preferStoredHostKeyTypes(
  offered: readonly string[],
  storedAlgorithms: readonly string[]
): string[] {
  const storedTypes = new Set(storedAlgorithms.map(hostKeyType))
  if (storedTypes.size === 0) {
    return [...offered]
  }
  const preferred = offered.filter((name) => storedTypes.has(hostKeyType(name)))
  const rest = offered.filter((name) => !storedTypes.has(hostKeyType(name)))
  return [...preferred, ...rest]
}
