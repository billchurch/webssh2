// tests/integration/test-host-keys.vitest.ts
// The test host key helpers return keys ssh2 parses, every time: ssh2's own
// generator writes an unparseable ed25519 key about once in 280 tries
// (72 of 20,000 with ssh2 1.17.0).

import { describe, expect, it } from 'vitest'
import { utils as sshUtils } from 'ssh2'
import {
  MAX_HOST_KEY_ATTEMPTS,
  generateTestHostKey,
  generateTestHostKeyPair,
  type RawKeyPair,
  type TestHostKeyPair
} from './test-host-keys.js'

const LOOP_COUNT = 2000
const UNPARSEABLE: RawKeyPair = { private: 'not a key', public: 'ssh-ed25519 bm90IGEga2V5' }

const expectPairParses = (pair: TestHostKeyPair, keyType: string): void => {
  const parsed = sshUtils.parseKey(pair.privateKey)
  if (parsed instanceof Error) {
    throw parsed
  }
  expect(parsed.type).toBe(keyType)
  expect(parsed.getPublicSSH().toString('base64')).toBe(pair.publicBlob)
}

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

  it('gives ed25519 and RSA pairs whose blob is the private key\'s public key', () => {
    expectPairParses(generateTestHostKeyPair('ed25519'), 'ssh-ed25519')
    expectPairParses(generateTestHostKeyPair('rsa'), 'ssh-rsa')
  })

  it('skips a generated pair that does not parse and tries again', () => {
    const good = sshUtils.generateKeyPairSync('ed25519')
    const queue: RawKeyPair[] = [UNPARSEABLE, UNPARSEABLE, good]
    let calls = 0
    const pair = generateTestHostKeyPair('ed25519', () => {
      calls += 1
      return queue.shift() ?? good
    })
    expect(calls).toBe(3)
    expect(pair.privateKey).toBe(good.private)
  })

  it('gives up with an error when no generated pair parses', () => {
    let calls = 0
    expect(() =>
      generateTestHostKeyPair('ed25519', () => {
        calls += 1
        return UNPARSEABLE
      })
    ).toThrow(/no parseable ed25519 host key/)
    expect(calls).toBe(MAX_HOST_KEY_ATTEMPTS)
  })
})
