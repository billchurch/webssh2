// tests/unit/config/algorithm-presets.vitest.ts
// Unit tests for algorithm preset lookup (issue #561: prototype-member names)

import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import {
  ALGORITHM_PRESETS,
  getAlgorithmPreset,
  resolveAlgorithmPreset,
  type Algorithms
} from '../../../app/config/algorithm-presets.js'
import { DEFAULT_SSH_ALGORITHMS } from '../../../app/config/default-config.js'

describe('getAlgorithmPreset', () => {
  it.each(['modern', 'legacy', 'strict', 'cnsa1', 'strongest-first'])('returns the %s preset', (name) => {
    // eslint-disable-next-line security/detect-object-injection -- test data uses known preset names only
    expect(getAlgorithmPreset(name)).toEqual(ALGORITHM_PRESETS[name])
  })

  it('is case-insensitive', () => {
    expect(getAlgorithmPreset('MODERN')).toEqual(ALGORITHM_PRESETS['modern'])
  })

  it('returns undefined for unknown preset names', () => {
    expect(getAlgorithmPreset('banana')).toBeUndefined()
  })

  it.each(['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__'])(
    'returns undefined for prototype-member name %s',
    (name) => {
      expect(getAlgorithmPreset(name)).toBeUndefined()
    }
  )
})

// Issue #674: opt-in cnsa1 and strongest-first presets
const ssh2Constants = createRequire(import.meta.url)('ssh2/lib/protocol/constants.js') as Record<
  'SUPPORTED_KEX' | 'SUPPORTED_CIPHER' | 'SUPPORTED_MAC' | 'SUPPORTED_SERVER_HOST_KEY' | 'SUPPORTED_COMPRESSION',
  string[]
>

const SSH2_SUPPORTED: Record<keyof Algorithms, string[]> = {
  kex: ssh2Constants.SUPPORTED_KEX,
  cipher: ssh2Constants.SUPPORTED_CIPHER,
  hmac: ssh2Constants.SUPPORTED_MAC,
  serverHostKey: ssh2Constants.SUPPORTED_SERVER_HOST_KEY,
  compress: ssh2Constants.SUPPORTED_COMPRESSION,
}

const CATEGORIES: Array<keyof Algorithms> = ['kex', 'cipher', 'hmac', 'serverHostKey', 'compress']

const presetOf = (name: string): Algorithms => {
  const preset = getAlgorithmPreset(name)
  if (preset === undefined) {
    throw new Error(`missing preset ${name}`)
  }
  return preset
}

describe('every preset', () => {
  it.each(Object.keys(ALGORITHM_PRESETS))('%s names only algorithms ssh2 supports', (name) => {
    const preset = presetOf(name)
    for (const category of CATEGORIES) {
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      const supported = SSH2_SUPPORTED[category]
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      for (const algorithm of preset[category]) {
        expect(supported, `${name}.${category}`).toContain(algorithm)
      }
    }
  })
})

describe('cnsa1 preset', () => {
  it('holds exactly the CNSA 1.0 algorithms', () => {
    expect(presetOf('cnsa1')).toEqual({
      kex: ['ecdh-sha2-nistp384', 'diffie-hellman-group16-sha512', 'diffie-hellman-group18-sha512'],
      cipher: ['aes256-gcm@openssh.com', 'aes256-ctr'],
      hmac: ['hmac-sha2-512-etm@openssh.com', 'hmac-sha2-512'],
      serverHostKey: ['ecdsa-sha2-nistp384', 'rsa-sha2-512'],
      compress: ['none'],
    })
  })

  it('excludes the 2048-bit group14 and P-256', () => {
    const preset = presetOf('cnsa1')
    expect(preset.kex.some((kex) => kex.includes('group14'))).toBe(false)
    expect(preset.kex).not.toContain('ecdh-sha2-nistp256')
    expect(preset.serverHostKey).not.toContain('ecdsa-sha2-nistp256')
  })
})

describe('strongest-first preset', () => {
  const preset = presetOf('strongest-first')

  it.each(CATEGORIES)('keeps every default %s algorithm', (category) => {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    expect(preset[category]).toEqual(expect.arrayContaining(DEFAULT_SSH_ALGORITHMS[category]))
  })

  it('matches the default except for host-key order (#683)', () => {
    expect(preset.kex).toEqual(DEFAULT_SSH_ALGORITHMS.kex)
    expect(preset.cipher).toEqual(DEFAULT_SSH_ALGORITHMS.cipher)
    expect(preset.hmac).toEqual(DEFAULT_SSH_ALGORITHMS.hmac)
    expect(preset.compress).toEqual(DEFAULT_SSH_ALGORITHMS.compress)
    expect(preset.serverHostKey).not.toEqual(DEFAULT_SSH_ALGORITHMS.serverHostKey)
    expect(preset.serverHostKey).toHaveLength(DEFAULT_SSH_ALGORITHMS.serverHostKey.length)
    expect(preset.serverHostKey).toEqual(
      expect.arrayContaining(DEFAULT_SSH_ALGORITHMS.serverHostKey)
    )
  })

  it('has no duplicates', () => {
    for (const category of CATEGORIES) {
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      expect(new Set(preset[category]).size).toBe(preset[category].length)
    }
  })

  it('puts CNSA algorithms first in every category', () => {
    expect(preset.kex[0]).toBe('ecdh-sha2-nistp384')
    expect(preset.cipher[0]).toBe('aes256-gcm@openssh.com')
    expect(preset.hmac[0]).toBe('hmac-sha2-512-etm@openssh.com')
    expect(preset.serverHostKey[0]).toBe('ecdsa-sha2-nistp384')
  })

  it('puts every CNSA-grade algorithm ahead of the rest', () => {
    // cnsa1's algorithms, plus the P-521 curves and the non-OpenSSH name for
    // AES-256-GCM, which are CNSA-grade but outside cnsa1's exact list
    const cnsa = presetOf('cnsa1')
    const cnsaGrade = new Set<string>([
      ...cnsa.kex,
      ...cnsa.cipher,
      ...cnsa.hmac,
      ...cnsa.serverHostKey,
      'ecdh-sha2-nistp521',
      'ecdsa-sha2-nistp521',
      'aes256-gcm',
    ])
    for (const category of ['kex', 'cipher', 'hmac', 'serverHostKey'] as const) {
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      const list = preset[category]
      const firstOther = list.findIndex((alg) => !cnsaGrade.has(alg))
      expect(firstOther, category).toBeGreaterThan(0)
      expect(list.slice(firstOther).some((alg) => cnsaGrade.has(alg)), category).toBe(false)
    }
  })

  it('puts SHA-1 and CBC last', () => {
    expect(preset.kex.at(-1)).toBe('diffie-hellman-group14-sha1')
    expect(preset.hmac.slice(-2)).toEqual(['hmac-sha1-etm@openssh.com', 'hmac-sha1'])
    expect(preset.serverHostKey.at(-1)).toBe('ssh-rsa')
    expect(preset.cipher.at(-1)).toBe('aes256-cbc')
  })
})

describe('existing presets are unchanged', () => {
  it('keeps modern, legacy and strict as they were', () => {
    expect(presetOf('strict')).toEqual({
      cipher: ['aes256-gcm@openssh.com'],
      kex: ['ecdh-sha2-nistp256'],
      hmac: ['hmac-sha2-256'],
      compress: ['none'],
      serverHostKey: ['ecdsa-sha2-nistp256'],
    })
    expect(presetOf('modern').kex).toEqual(['ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521'])
    expect(presetOf('legacy').kex).toEqual(['diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1'])
  })
})

describe('resolveAlgorithmPreset', () => {
  it('does nothing when no preset is given', () => {
    expect(resolveAlgorithmPreset(undefined, { kex: ['curve25519-sha256'] })).toEqual({
      algorithms: undefined,
      warning: undefined,
    })
  })

  it('returns a copy of the preset', () => {
    const resolved = resolveAlgorithmPreset('cnsa1', {})
    expect(resolved.warning).toBeUndefined()
    expect(resolved.algorithms).toEqual(ALGORITHM_PRESETS['cnsa1'])
    expect(resolved.algorithms?.kex).not.toBe(ALGORITHM_PRESETS['cnsa1']?.kex)
  })

  it('lets an explicit per-category list override the preset', () => {
    const resolved = resolveAlgorithmPreset('cnsa1', { kex: ['ecdh-sha2-nistp521'] })
    expect(resolved.algorithms?.kex).toEqual(['ecdh-sha2-nistp521'])
    expect(resolved.algorithms?.cipher).toEqual(ALGORITHM_PRESETS['cnsa1']?.cipher)
  })

  it.each([['banana'], ['constructor'], [42], [null]])('warns and ignores the unknown preset %j', (name) => {
    const resolved = resolveAlgorithmPreset(name, {})
    expect(resolved.algorithms).toBeUndefined()
    expect(resolved.warning).toMatch(/unknown algorithm preset/)
    expect(resolved.warning).toContain('cnsa1')
  })
})
