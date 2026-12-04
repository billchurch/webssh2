// client/src/utils/connection-info.ts
// Validation and labels for the server's opt-in 'connection-info' event
// (#679): the SSH key exchange, host key and cipher a session negotiated.

import type {
  ConnectionInfoPayload,
  ConnectionSecurityTag
} from '../types/events.d'

const TAG_LABELS: ReadonlyMap<ConnectionSecurityTag, string> = new Map([
  ['post-quantum', 'post-quantum'],
  ['cnsa1', 'CNSA 1.0'],
  ['classical', 'classical']
])

// Algorithm names are short printable ASCII tokens (RFC 4251 section 6)
const ALGORITHM_NAME = /^[\x21-\x7e]{1,64}$/

function isAlgorithmName(value: unknown): value is string {
  return typeof value === 'string' && ALGORITHM_NAME.test(value)
}

function isTag(value: unknown): value is ConnectionSecurityTag {
  return (
    typeof value === 'string' && TAG_LABELS.has(value as ConnectionSecurityTag)
  )
}

/**
 * Accept a 'connection-info' payload only when every field has the
 * expected shape; anything else is dropped.
 */
export function parseConnectionInfo(
  raw: unknown
): ConnectionInfoPayload | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const { kex, serverHostKey, cipher, tag } = raw as Record<string, unknown>
  if (
    !isAlgorithmName(kex) ||
    !isAlgorithmName(serverHostKey) ||
    !isAlgorithmName(cipher) ||
    !isTag(tag)
  ) {
    return null
  }
  return { kex, serverHostKey, cipher, tag }
}

/** The text shown for a tag: post-quantum, CNSA 1.0 or classical */
export function connectionTagLabel(tag: ConnectionSecurityTag): string {
  return TAG_LABELS.get(tag) ?? 'classical'
}
