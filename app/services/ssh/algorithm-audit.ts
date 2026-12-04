// app/services/ssh/algorithm-audit.ts
// Pure check of an SSH handshake's negotiated algorithms against an audit
// profile, and the ssh_algorithms_negotiated event data it produces (#677).

import type { NegotiatedAlgorithms } from 'ssh2'
import { ok, err } from '../../utils/result.js'
import type { Result } from '../../types/result.js'
import type { AlgorithmAuditProfile } from '../../types/config.js'
import type { AuditCategory } from '../../config/algorithm-audit.js'
import type { LogLevel } from '../../logging/levels.js'

/**
 * The negotiated algorithms in the shape of algorithm-capture's AlgorithmSet,
 * one value per category. `mac` is null when the cipher is an AEAD cipher
 * (GCM, ChaCha20-Poly1305), whose integrity is built in. Server-to-client
 * values are given only when they differ from client-to-server.
 */
export interface NegotiatedAlgorithmSet {
  readonly kex: string
  readonly serverHostKey: string
  readonly cipher: string
  readonly mac: string | null
  readonly compress: string
  readonly serverToClient?: {
    readonly cipher: string
    readonly mac: string | null
    readonly compress: string
  }
}

export interface AlgorithmAuditOutcome {
  readonly level: LogLevel
  readonly message: string
  readonly data: Record<string, unknown>
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function macOrNull(mac: unknown): string | null {
  return nonEmpty(mac) ? mac : null
}

/**
 * Normalize ssh2's handshake payload. Fails when a required value is
 * missing, so a malformed payload never produces a misleading event.
 * @pure
 */
export function normalizeNegotiated(
  negotiated: NegotiatedAlgorithms
): Result<NegotiatedAlgorithmSet, string> {
  const { kex, serverHostKey, cs, sc } = negotiated
  if (!nonEmpty(kex) || !nonEmpty(serverHostKey) || !nonEmpty(cs.cipher)) {
    return err('handshake did not report kex, host key and cipher')
  }

  const base = {
    kex,
    serverHostKey,
    cipher: cs.cipher,
    mac: macOrNull(cs.mac),
    compress: cs.compress
  }
  const differs = sc.cipher !== cs.cipher || sc.mac !== cs.mac || sc.compress !== cs.compress
  if (!differs) {
    return ok(base)
  }
  return ok({
    ...base,
    serverToClient: { cipher: sc.cipher, mac: macOrNull(sc.mac), compress: sc.compress }
  })
}

function valuesFor(set: NegotiatedAlgorithmSet, category: AuditCategory): ReadonlyArray<string | null> {
  switch (category) {
    case 'kex':
      return [set.kex]
    case 'serverHostKey':
      return [set.serverHostKey]
    case 'cipher':
      return [set.cipher, set.serverToClient?.cipher ?? set.cipher]
    case 'mac':
      return [set.mac, set.serverToClient === undefined ? set.mac : set.serverToClient.mac]
    default: {
      const unreachable: never = category
      return unreachable
    }
  }
}

const CATEGORIES: readonly AuditCategory[] = ['kex', 'serverHostKey', 'cipher', 'mac']

/**
 * The categories whose negotiated algorithm falls outside the profile. A
 * category with an empty profile list is not checked, and a null MAC (AEAD
 * cipher) is not checked: the cipher category covers it.
 * @pure
 */
export function findOutOfProfile(
  set: NegotiatedAlgorithmSet,
  profile: AlgorithmAuditProfile
): readonly AuditCategory[] {
  return CATEGORIES.filter((category) => {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    const allowed = profile[category]
    if (allowed.length === 0) {
      return false
    }
    return valuesFor(set, category).some((value) => value !== null && !allowed.includes(value))
  })
}

/**
 * Build the ssh_algorithms_negotiated event for one handshake: info when no
 * profile is set or the set is within it, warn naming the out-of-profile
 * categories otherwise.
 * @pure
 */
export function auditNegotiatedAlgorithms(
  negotiated: NegotiatedAlgorithms,
  profile: AlgorithmAuditProfile | undefined
): Result<AlgorithmAuditOutcome, string> {
  const normalized = normalizeNegotiated(negotiated)
  if (!normalized.ok) {
    return normalized
  }
  const set = normalized.value
  const data: Record<string, unknown> = { ...set }

  if (profile === undefined) {
    return ok({ level: 'info', message: 'SSH algorithms negotiated', data })
  }

  const outOfProfile = findOutOfProfile(set, profile)
  const checked = { ...data, profile: profile.name, outOfProfile: [...outOfProfile] }
  if (outOfProfile.length === 0) {
    return ok({ level: 'info', message: 'SSH algorithms negotiated', data: checked })
  }
  return ok({
    level: 'warn',
    message:
      `SSH algorithms negotiated outside the ${profile.name} profile: ${outOfProfile.join(', ')}`,
    data: checked
  })
}
