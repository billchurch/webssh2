/**
 * Tests for the opt-in 'connection-info' payload parser and tag labels (#679).
 * The payload arrives over the socket, so anything malformed is dropped.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const { parseConnectionInfo, connectionTagLabel } =
  await import('../client/src/utils/connection-info.ts')

const valid = {
  kex: 'curve25519-sha256',
  serverHostKey: 'ssh-ed25519',
  cipher: 'chacha20-poly1305@openssh.com',
  tag: 'classical'
}

describe('parseConnectionInfo', () => {
  it('accepts a well-formed payload and keeps only its known fields', () => {
    assert.deepStrictEqual(
      parseConnectionInfo({ ...valid, extra: '<script>' }),
      valid
    )
  })

  it('rejects non-objects', () => {
    assert.equal(parseConnectionInfo(null), null)
    assert.equal(parseConnectionInfo('classical'), null)
    assert.equal(parseConnectionInfo(undefined), null)
  })

  it('rejects an unknown tag', () => {
    assert.equal(parseConnectionInfo({ ...valid, tag: 'quantum-safe' }), null)
  })

  it('rejects missing, empty, spaced or oversized algorithm names', () => {
    assert.equal(parseConnectionInfo({ ...valid, kex: undefined }), null)
    assert.equal(parseConnectionInfo({ ...valid, cipher: '' }), null)
    assert.equal(
      parseConnectionInfo({ ...valid, serverHostKey: 'ssh ed25519' }),
      null
    )
    assert.equal(parseConnectionInfo({ ...valid, kex: 'a'.repeat(65) }), null)
  })
})

describe('connectionTagLabel', () => {
  it('names each tag as the status bar shows it', () => {
    assert.equal(connectionTagLabel('post-quantum'), 'post-quantum')
    assert.equal(connectionTagLabel('cnsa1'), 'CNSA 1.0')
    assert.equal(connectionTagLabel('classical'), 'classical')
  })
})
