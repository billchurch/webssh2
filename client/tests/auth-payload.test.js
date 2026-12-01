/**
 * mergeAuthPayload (client/src/utils/auth-payload.ts) builds the
 * `authenticate` payload: stored credentials, then the terminal size, then
 * the login form, later sources winning.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const { mergeAuthPayload } = await import('../client/src/utils/auth-payload.ts')

const base = {
  host: 'stored.example.test',
  port: 22,
  username: 'stored-user',
  term: 'xterm-color'
}

describe('mergeAuthPayload', () => {
  it('adds the terminal size to the stored credentials', () => {
    assert.deepEqual(mergeAuthPayload(base, { cols: 120, rows: 40 }, null), {
      ...base,
      cols: 120,
      rows: 40
    })
  })

  it('lets the login form override stored credentials and size', () => {
    const form = { host: 'form.example.test', username: 'form-user', cols: 80 }
    assert.deepEqual(mergeAuthPayload(base, { cols: 120, rows: 40 }, form), {
      ...base,
      host: 'form.example.test',
      username: 'form-user',
      cols: 80,
      rows: 40
    })
  })

  it('leaves out a zero dimension', () => {
    const merged = mergeAuthPayload(base, { cols: 0, rows: 0 }, null)
    assert.equal('cols' in merged, false)
    assert.equal('rows' in merged, false)
  })

  it('treats a missing form as no overrides', () => {
    assert.deepEqual(
      mergeAuthPayload(base, { cols: 0, rows: 0 }, null),
      mergeAuthPayload(base, { cols: 0, rows: 0 }, {})
    )
  })

  it('does not change its inputs', () => {
    const form = { username: 'form-user' }
    const before = { base: { ...base }, form: { ...form } }
    mergeAuthPayload(base, { cols: 1, rows: 1 }, form)
    assert.deepEqual({ base, form }, before)
  })
})
