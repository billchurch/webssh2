/**
 * Tests for the Socket.IO handshake auth payload built from the
 * gateway-injected socket.token.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const { resolveHandshakeAuth } =
  await import('../client/src/utils/handshake-auth.ts')

const TOKEN = 'AbC-123_xyz'
const ANONYMOUS_TOKEN = 'a.t5x9k2.bm9uY2U.bWFj-_'

describe('resolveHandshakeAuth', () => {
  it('wraps a well-formed token', () => {
    assert.deepEqual(resolveHandshakeAuth(TOKEN), { token: TOKEN })
    assert.deepEqual(resolveHandshakeAuth(ANONYMOUS_TOKEN), {
      token: ANONYMOUS_TOKEN
    })
  })

  it('sends no auth payload without a usable token', () => {
    for (const value of [
      undefined,
      null,
      '',
      42,
      {},
      ['a'],
      'has space',
      'a'.repeat(161),
      'x"y'
    ]) {
      assert.equal(resolveHandshakeAuth(value), undefined)
    }
  })

  it('adds storedLogin: false when the page declined the stored login', () => {
    assert.deepEqual(resolveHandshakeAuth(TOKEN, false), {
      token: TOKEN,
      storedLogin: false
    })
    assert.deepEqual(resolveHandshakeAuth(undefined, false), {
      storedLogin: false
    })
  })

  it('sends storedLogin only for the literal false', () => {
    for (const value of [undefined, null, true, 'false', 0, {}]) {
      assert.deepEqual(resolveHandshakeAuth(TOKEN, value), { token: TOKEN })
    }
  })
})
