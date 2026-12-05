// tests/integration/test-host-keys.vitest.ts
// The test host key helpers return keys ssh2 parses, every time: ssh2's own
// generator writes an unparseable ed25519 key about once in 300 tries.

import { describe, expect, it } from 'vitest'
import { utils as sshUtils } from 'ssh2'
import { generateTestHostKey, generateTestHostKeyPair } from './test-host-keys.js'

const LOOP_COUNT = 2000

describe('test host keys', () => {
  it(`gives ${LOOP_COUNT} ed25519 host keys in a row that all parse`, () => {
    const failures: string[] = []
    for (let i = 0; i < LOOP_COUNT; i += 1) {
      const parsed = sshUtils.parseKey(generateTestHostKey())
      if (parsed instanceof Error) {
        failures.push(parsed.message)
      }
    }
    expect(failures).toEqual([])
  })

  it('gives a pair whose public blob is the private key\'s public key', () => {
    const pair = generateTestHostKeyPair('ed25519')
    const parsed = sshUtils.parseKey(pair.privateKey)
    if (parsed instanceof Error) {
      throw parsed
    }
    expect(parsed.type).toBe('ssh-ed25519')
    expect(parsed.getPublicSSH().toString('base64')).toBe(pair.publicBlob)
    expect(pair.publicKey).toBe(`ssh-ed25519 ${pair.publicBlob}`)
  })

  it('gives an RSA pair that parses', () => {
    const pair = generateTestHostKeyPair('rsa')
    const parsed = sshUtils.parseKey(pair.privateKey)
    if (parsed instanceof Error) {
      throw parsed
    }
    expect(parsed.type).toBe('ssh-rsa')
    expect(parsed.getPublicSSH().toString('base64')).toBe(pair.publicBlob)
  })
})
