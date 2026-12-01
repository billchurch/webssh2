/**
 * validatePrivateKeyDeep: finds the PEM block, decodes its base64 body and
 * checks the payload's structure (OpenSSH magic, or a DER SEQUENCE).
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { generateKeyPairSync } from 'node:crypto'

await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const { validatePrivateKeyDeep } = await import('../client/src/utils/index.ts')

const pem = (label, bytes) =>
  `-----BEGIN ${label}-----\n${Buffer.from(bytes)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')}\n-----END ${label}-----\n`

const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 })
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })

describe('validatePrivateKeyDeep', () => {
  it('accepts a PKCS#8 key', () => {
    const key = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' })
    assert.deepEqual(validatePrivateKeyDeep(key), { format: 'PKCS8' })
  })

  it('accepts a PKCS#1 RSA key', () => {
    const key = rsa.privateKey.export({ type: 'pkcs1', format: 'pem' })
    assert.deepEqual(validatePrivateKeyDeep(key), { format: 'PKCS1-RSA' })
  })

  it('accepts an EC key', () => {
    const key = ec.privateKey.export({ type: 'sec1', format: 'pem' })
    assert.deepEqual(validatePrivateKeyDeep(key), { format: 'EC' })
  })

  it('accepts an OpenSSH key by its magic', () => {
    const body = Buffer.concat([
      Buffer.from('openssh-key-v1\0', 'latin1'),
      Buffer.alloc(32, 1)
    ])
    assert.deepEqual(validatePrivateKeyDeep(pem('OPENSSH PRIVATE KEY', body)), {
      format: 'OPENSSH'
    })
  })

  it('accepts surrounding text and whitespace', () => {
    const key = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' })
    assert.deepEqual(validatePrivateKeyDeep(`  note\n${key}\n  `), {
      format: 'PKCS8'
    })
  })

  it('rejects an OpenSSH block without the magic', () => {
    const body = Buffer.from('not-openssh-key-v1-at-all', 'latin1')
    assert.equal(validatePrivateKeyDeep(pem('OPENSSH PRIVATE KEY', body)), null)
  })

  it('rejects a DER block that is not a SEQUENCE', () => {
    assert.equal(
      validatePrivateKeyDeep(pem('PRIVATE KEY', [0x02, 0x01, 0x00])),
      null
    )
  })

  it('rejects a body that is not base64', () => {
    const key = '-----BEGIN PRIVATE KEY-----\n@@@@\n-----END PRIVATE KEY-----'
    assert.equal(validatePrivateKeyDeep(key), null)
  })

  it('rejects text with no private key block', () => {
    assert.equal(validatePrivateKeyDeep(''), null)
    assert.equal(validatePrivateKeyDeep('ssh-ed25519 AAAA user@host'), null)
    assert.equal(
      validatePrivateKeyDeep(
        '-----BEGIN PRIVATE KEY----------END PRIVATE KEY-----'
      ),
      null
    )
  })
})
