// tests/unit/services/host-key/host-key-decision.vitest.ts
// Pure host-key decisions: per host, not per key type

import { describe, it, expect } from 'vitest'
import {
  decideHostKey,
  hostKeyType,
  normalizeHostName,
  preferStoredHostKeyTypes,
} from '../../../../app/services/host-key/host-key-decision.js'
import { TEST_IPS } from '../../../test-constants.js'

// Deterministic test data, not real SSH keys
const KEY_ED25519 = 'AAAAC3NzaC1lZDI1NTE5AAAAIHVKcNtf2JfGHbMHOiT6VNBBpJIxMZpL'
const KEY_ED25519_OTHER = 'AAAAC3NzaC1lZDI1NTE5AAAAIFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF'
const KEY_RSA = 'AAAAB3NzaC1yc2EAAAADAQABAAABgQC7lPe5xp0h'
const KEY_ECDSA = 'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAI'

describe('decideHostKey', () => {
  it('is unknown when nothing is stored for the host', () => {
    expect(decideHostKey([], 'ssh-ed25519', KEY_ED25519)).toEqual({ status: 'unknown' })
  })

  it('trusts the stored key of the presented type', () => {
    const stored = [
      { algorithm: 'ssh-rsa', key: KEY_RSA },
      { algorithm: 'ssh-ed25519', key: KEY_ED25519 },
    ]
    expect(decideHostKey(stored, 'ssh-ed25519', KEY_ED25519)).toEqual({
      status: 'trusted',
      storedKey: KEY_ED25519,
      storedAlgorithm: 'ssh-ed25519',
    })
  })

  it('reports key-changed when the stored key of that type differs', () => {
    const stored = [{ algorithm: 'ssh-ed25519', key: KEY_ED25519 }]
    expect(decideHostKey(stored, 'ssh-ed25519', KEY_ED25519_OTHER)).toEqual({
      status: 'mismatch',
      reason: 'key-changed',
      storedKey: KEY_ED25519,
      storedAlgorithm: 'ssh-ed25519',
    })
  })

  it('reports a mismatch, not unknown, when the host has keys but none of the presented type', () => {
    const stored = [{ algorithm: 'ssh-ed25519', key: KEY_ED25519 }]
    for (const [algorithm, key] of [
      ['ssh-rsa', KEY_RSA],
      ['ecdsa-sha2-nistp256', KEY_ECDSA],
    ] as const) {
      expect(decideHostKey(stored, algorithm, key)).toEqual({
        status: 'mismatch',
        reason: 'type-not-stored',
        storedKey: KEY_ED25519,
        storedAlgorithm: 'ssh-ed25519',
      })
    }
  })

  it('does not trust a stored key presented under another type name', () => {
    const stored = [{ algorithm: 'ssh-ed25519', key: KEY_ED25519 }]
    expect(decideHostKey(stored, 'ssh-rsa', KEY_ED25519).status).toBe('mismatch')
  })

  it('treats rsa-sha2-256 and rsa-sha2-512 entries as ssh-rsa keys', () => {
    const stored = [{ algorithm: 'rsa-sha2-512', key: KEY_RSA }]
    expect(decideHostKey(stored, 'ssh-rsa', KEY_RSA).status).toBe('trusted')
    expect(decideHostKey(stored, 'ssh-rsa', KEY_ED25519)).toMatchObject({
      status: 'mismatch',
      reason: 'key-changed',
    })
  })
})

describe('hostKeyType', () => {
  it('maps RSA signature algorithms to ssh-rsa and leaves others alone', () => {
    expect(hostKeyType('rsa-sha2-256')).toBe('ssh-rsa')
    expect(hostKeyType('rsa-sha2-512')).toBe('ssh-rsa')
    expect(hostKeyType('ssh-rsa')).toBe('ssh-rsa')
    expect(hostKeyType('ssh-ed25519')).toBe('ssh-ed25519')
    expect(hostKeyType('ecdsa-sha2-nistp384')).toBe('ecdsa-sha2-nistp384')
  })
})

describe('normalizeHostName', () => {
  it('ignores ASCII case, IPv6 brackets and a trailing dot', () => {
    expect(normalizeHostName('Server1.Example.COM.')).toBe('server1.example.com')
    expect(normalizeHostName(`[${TEST_IPS.LINK_LOCAL_V6}]`)).toBe(TEST_IPS.LINK_LOCAL_V6)
    expect(normalizeHostName(TEST_IPS.LINK_LOCAL_V6_ALT_UPPER)).toBe(TEST_IPS.LINK_LOCAL_V6_ALT)
    expect(normalizeHostName('server1.example.com')).toBe('server1.example.com')
  })
})

describe('preferStoredHostKeyTypes', () => {
  const offered = [
    'ssh-ed25519',
    'rsa-sha2-512',
    'rsa-sha2-256',
    'ecdsa-sha2-nistp256',
    'ssh-rsa',
  ]

  it('puts the stored key types first, each group in configured order', () => {
    expect(preferStoredHostKeyTypes(offered, ['ssh-rsa'])).toEqual([
      'rsa-sha2-512',
      'rsa-sha2-256',
      'ssh-rsa',
      'ssh-ed25519',
      'ecdsa-sha2-nistp256',
    ])
    expect(preferStoredHostKeyTypes(offered, ['ecdsa-sha2-nistp256', 'ssh-ed25519'])).toEqual([
      'ssh-ed25519',
      'ecdsa-sha2-nistp256',
      'rsa-sha2-512',
      'rsa-sha2-256',
      'ssh-rsa',
    ])
  })

  it('never adds an algorithm that is not configured', () => {
    expect(preferStoredHostKeyTypes(['ssh-ed25519'], ['ecdsa-sha2-nistp521'])).toEqual([
      'ssh-ed25519',
    ])
  })

  it('keeps the configured order when nothing is stored', () => {
    expect(preferStoredHostKeyTypes(offered, [])).toEqual(offered)
  })
})
