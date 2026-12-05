// tests/unit/config/algorithm-audit-config.vitest.ts
// ssh.algorithmAudit parsing from config.json and the environment: off by
// default, a preset name or explicit lists as the profile, and an invalid
// value warns and falls back to off (ADR 0002).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEnhancedConfig } from '../../../app/config.js'
import {
  ALGORITHM_AUDIT_ENABLED_ENV,
  ALGORITHM_AUDIT_PROFILE_ENV,
  parseAlgorithmAuditEnabled,
  parseAlgorithmAuditProfile,
  resolveAlgorithmAudit
} from '../../../app/config/algorithm-audit.js'
import { ALGORITHM_PRESETS } from '../../../app/config/algorithm-presets.js'
import type { Config } from '../../../app/types/config.js'
import * as logger from '../../../app/logger.js'
import * as configLoader from '../../../app/config/config-loader.js'
import { TEST_SESSION_SECRET } from '../../test-constants.js'

vi.mock('../../../app/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof logger>()
  return { ...actual, logAlgorithmAuditConfigWarning: vi.fn() }
})

vi.mock('../../../app/config/config-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof configLoader>()
  return { ...actual, readConfigFile: vi.fn() }
})

const CNSA1 = ALGORITHM_PRESETS['cnsa1']

const CNSA1_PROFILE = {
  name: 'cnsa1',
  kex: CNSA1?.kex,
  serverHostKey: CNSA1?.serverHostKey,
  cipher: CNSA1?.cipher,
  mac: CNSA1?.hmac
}

async function load(
  fileAudit: unknown,
  env: Record<string, string> = {}
): Promise<Config['ssh']['algorithmAudit']> {
  const exists = fileAudit !== undefined
  if (exists) {
    vi.mocked(configLoader.readConfigFile).mockResolvedValue({
      ok: true,
      value: JSON.stringify({ ssh: { algorithmAudit: fileAudit } })
    })
  }
  const result = await loadEnhancedConfig(
    { location: 'currentWorkingDirectory', exists },
    TEST_SESSION_SECRET,
    env
  )
  if (!result.ok) {
    throw new Error(JSON.stringify(result.error))
  }
  return result.value.ssh.algorithmAudit
}

describe('parseAlgorithmAuditProfile', () => {
  it('expands a preset name, in any case, to its lists', () => {
    const result = parseAlgorithmAuditProfile('CNSA1')
    expect(result).toEqual({ ok: true, value: CNSA1_PROFILE })
  })

  it('takes explicit lists and leaves the categories it omits unchecked', () => {
    const result = parseAlgorithmAuditProfile({ kex: ['ecdh-sha2-nistp384'], mac: [' hmac-sha2-512 '] })
    expect(result).toEqual({
      ok: true,
      value: {
        name: 'custom',
        kex: ['ecdh-sha2-nistp384'],
        serverHostKey: [],
        cipher: [],
        mac: ['hmac-sha2-512']
      }
    })
  })

  it('takes explicit lists as JSON from the environment', () => {
    const result = parseAlgorithmAuditProfile('{"cipher":["aes256-gcm@openssh.com"]}')
    expect(result.ok && result.value.cipher).toEqual(['aes256-gcm@openssh.com'])
  })

  it.each([
    ['an unknown preset', 'no-such-preset', 'unknown profile'],
    ['an unknown category', { hmac: ['hmac-sha2-512'] }, 'unknown profile key "hmac"'],
    ['a list that is not strings', { kex: [1] }, 'profile.kex must be a list'],
    ['lists with no algorithms', { kex: [] }, 'profile lists no algorithms'],
    ['malformed JSON', '{"kex":', 'not a valid JSON object'],
    ['a number', 42, 'preset name or an object'],
    ['an array', ['cnsa1'], 'preset name or an object']
  ])('rejects %s', (_label, raw, message) => {
    const result = parseAlgorithmAuditProfile(raw)
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.error).toContain(message)
  })
})

describe('parseAlgorithmAuditEnabled', () => {
  it.each([
    [true, true],
    [false, false],
    ['true', true],
    [' TRUE ', true],
    ['false', false]
  ])('parses %j as %j', (raw, expected) => {
    expect(parseAlgorithmAuditEnabled(raw)).toEqual({ ok: true, value: expected })
  })

  it.each(['maybe', '2', 1, {}])('rejects %j', (raw) => {
    expect(parseAlgorithmAuditEnabled(raw).ok).toBe(false)
  })
})

describe('resolveAlgorithmAudit', () => {
  it('leaves unset values undefined', () => {
    expect(resolveAlgorithmAudit(undefined, '')).toEqual({
      enabled: undefined,
      profile: undefined,
      warnings: []
    })
  })

  it('turns an invalid enabled value off with a warning', () => {
    const resolved = resolveAlgorithmAudit('maybe', undefined)
    expect(resolved.enabled).toBe(false)
    expect(resolved.warnings).toHaveLength(1)
  })

  it('drops an invalid profile with a warning', () => {
    const resolved = resolveAlgorithmAudit(true, 'nope')
    expect(resolved.enabled).toBe(true)
    expect(resolved.profile).toBeUndefined()
    expect(resolved.warnings).toHaveLength(1)
  })
})

describe('ssh.algorithmAudit config loading', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('is off by default', async () => {
    expect(await load(undefined)).toEqual({ enabled: false })
  })

  it('reads enabled and a preset profile from config.json', async () => {
    expect(await load({ enabled: true, profile: 'cnsa1' })).toEqual({
      enabled: true,
      profile: CNSA1_PROFILE
    })
    expect(logger.logAlgorithmAuditConfigWarning).not.toHaveBeenCalled()
  })

  it('reads explicit lists from config.json', async () => {
    const audit = await load({ enabled: true, profile: { kex: ['ecdh-sha2-nistp384'] } })
    expect(audit?.profile?.name).toBe('custom')
    expect(audit?.profile?.kex).toEqual(['ecdh-sha2-nistp384'])
  })

  it('reads the environment, which overrides config.json', async () => {
    const audit = await load(
      { enabled: true, profile: { kex: ['curve25519-sha256'] } },
      { [ALGORITHM_AUDIT_ENABLED_ENV]: 'false', [ALGORITHM_AUDIT_PROFILE_ENV]: 'cnsa1' }
    )
    expect(audit).toEqual({ enabled: false, profile: CNSA1_PROFILE })
  })

  it('warns and falls back to off for an invalid config.json value', async () => {
    expect(await load({ enabled: 'sometimes', profile: 'bogus' })).toEqual({ enabled: false })
    expect(logger.logAlgorithmAuditConfigWarning).toHaveBeenCalledTimes(2)
    expect(logger.logAlgorithmAuditConfigWarning).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'config.json' })
    )
  })

  it('warns and drops a config.json block that is not an object', async () => {
    expect(await load('cnsa1')).toEqual({ enabled: false })
    expect(logger.logAlgorithmAuditConfigWarning).toHaveBeenCalledTimes(1)
  })

  it('names the environment variable at fault', async () => {
    const audit = await load(undefined, {
      [ALGORITHM_AUDIT_ENABLED_ENV]: 'true',
      [ALGORITHM_AUDIT_PROFILE_ENV]: 'bogus'
    })
    expect(audit).toEqual({ enabled: true })
    expect(logger.logAlgorithmAuditConfigWarning).toHaveBeenCalledWith(
      expect.objectContaining({ source: ALGORITHM_AUDIT_PROFILE_ENV })
    )
  })
})
