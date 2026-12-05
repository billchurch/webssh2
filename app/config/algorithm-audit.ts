// app/config/algorithm-audit.ts
// Pure parsing for ssh.algorithmAudit: the opt-in negotiated-algorithm event
// and the profile its negotiated algorithms are checked against (#677).

import { ok, err } from '../utils/result.js'
import { BOOLEAN_WORDS_TEXT, parseBooleanValue } from './env-parser.js'
import type { Result } from '../types/result.js'
import { ALGORITHM_PRESETS, getAlgorithmPreset } from './algorithm-presets.js'
import type { AlgorithmAuditProfile } from '../types/config.js'

export type { AlgorithmAuditConfig, AlgorithmAuditProfile } from '../types/config.js'

export const ALGORITHM_AUDIT_SETTING = 'ssh.algorithmAudit'
export const ALGORITHM_AUDIT_ENABLED_ENV = 'WEBSSH2_SSH_ALGORITHM_AUDIT'
export const ALGORITHM_AUDIT_PROFILE_ENV = 'WEBSSH2_SSH_ALGORITHM_AUDIT_PROFILE'

/** The negotiated categories a profile can constrain */
export const AUDIT_CATEGORIES = ['kex', 'serverHostKey', 'cipher', 'mac'] as const
export type AuditCategory = typeof AUDIT_CATEGORIES[number]

/** The values one source sets, plus the warnings raised while parsing them */
export interface AlgorithmAuditResolution {
  readonly enabled: boolean | undefined
  readonly profile: AlgorithmAuditProfile | undefined
  readonly warnings: readonly string[]
}

export const CUSTOM_PROFILE_NAME = 'custom'

const AUDIT_CATEGORY_SET = new Set<string>(AUDIT_CATEGORIES)

function profileFromPreset(name: string): Result<AlgorithmAuditProfile, string> {
  const preset = getAlgorithmPreset(name)
  if (preset === undefined) {
    const known = Object.keys(ALGORITHM_PRESETS).join(', ')
    return err(`unknown profile "${name}"; expected one of: ${known}, or an explicit list`)
  }
  return ok({
    name: name.toLowerCase(),
    kex: [...preset.kex],
    serverHostKey: [...preset.serverHostKey],
    cipher: [...preset.cipher],
    mac: [...preset.hmac]
  })
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function parseCategoryList(key: string, value: unknown): Result<string[], string> {
  if (!isStringList(value)) {
    return err(`profile.${key} must be a list of algorithm names`)
  }
  return ok(value.map((item) => item.trim()).filter((item) => item !== ''))
}

function profileFromObject(raw: Record<string, unknown>): Result<AlgorithmAuditProfile, string> {
  const lists = new Map<AuditCategory, string[]>()
  for (const [key, value] of Object.entries(raw)) {
    if (!AUDIT_CATEGORY_SET.has(key)) {
      return err(`unknown profile key "${key}"; expected ${AUDIT_CATEGORIES.join(', ')}`)
    }
    const parsed = parseCategoryList(key, value)
    if (!parsed.ok) {
      return parsed
    }
    lists.set(key as AuditCategory, parsed.value)
  }

  const profile: AlgorithmAuditProfile = {
    name: CUSTOM_PROFILE_NAME,
    kex: lists.get('kex') ?? [],
    serverHostKey: lists.get('serverHostKey') ?? [],
    cipher: lists.get('cipher') ?? [],
    mac: lists.get('mac') ?? []
  }
  const constrained = [...lists.values()].some((list) => list.length > 0)
  return constrained ? ok(profile) : err('profile lists no algorithms')
}

function parseJsonObject(raw: string): Result<Record<string, unknown>, string> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return ok(parsed as Record<string, unknown>)
    }
  } catch {
    // Fall through to the shared error
  }
  return err('profile is not a valid JSON object')
}

/**
 * Parse an algorithm audit profile: a preset name (`cnsa1`, `modern`, ...),
 * an object of explicit lists (`{ "kex": [...], "cipher": [...] }`), or, from
 * the environment, that object as JSON.
 * @pure
 */
export function parseAlgorithmAuditProfile(raw: unknown): Result<AlgorithmAuditProfile, string> {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('{')) {
      const parsed = parseJsonObject(trimmed)
      return parsed.ok ? profileFromObject(parsed.value) : parsed
    }
    return profileFromPreset(trimmed)
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return profileFromObject(raw as Record<string, unknown>)
  }
  return err('profile must be a preset name or an object of algorithm lists')
}

/**
 * Parse the `enabled` switch: a boolean, or from the environment
 * true/false, 1/0, yes/no or on/off (any case).
 * @pure
 */
export function parseAlgorithmAuditEnabled(raw: unknown): Result<boolean, string> {
  if (typeof raw === 'boolean') {
    return ok(raw)
  }
  if (typeof raw === 'string') {
    const parsed = raw.trim() === '' ? false : parseBooleanValue(raw)
    if (parsed !== undefined) {
      return ok(parsed)
    }
  }
  return err(`enabled must be ${BOOLEAN_WORDS_TEXT}`)
}

function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

/**
 * Resolve the raw `enabled` and `profile` values from one source. Unset
 * values stay undefined. An invalid `enabled` warns and resolves to false;
 * an invalid profile warns and is dropped, so the check stays off (ADR 0002).
 * @pure
 */
export function resolveAlgorithmAudit(
  rawEnabled: unknown,
  rawProfile: unknown
): AlgorithmAuditResolution {
  const warnings: string[] = []

  let enabled: boolean | undefined
  if (!isUnset(rawEnabled)) {
    const parsed = parseAlgorithmAuditEnabled(rawEnabled)
    if (parsed.ok) {
      enabled = parsed.value
    } else {
      enabled = false
      warnings.push(parsed.error)
    }
  }

  let profile: AlgorithmAuditProfile | undefined
  if (!isUnset(rawProfile)) {
    const parsed = parseAlgorithmAuditProfile(rawProfile)
    if (parsed.ok) {
      profile = parsed.value
    } else {
      warnings.push(parsed.error)
    }
  }

  return { enabled, profile, warnings }
}

/**
 * The `ssh.algorithmAudit` fields a resolution sets, for merging over the
 * lower-precedence sources.
 * @pure
 */
export function algorithmAuditFields(
  resolution: AlgorithmAuditResolution
): Record<string, unknown> {
  return {
    ...(resolution.enabled === undefined ? {} : { enabled: resolution.enabled }),
    ...(resolution.profile === undefined ? {} : { profile: resolution.profile })
  }
}
