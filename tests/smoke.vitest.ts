import { describe, it, expect } from 'vitest'
import { deepMerge } from '../app/utils/index.js'
import { parseSshTarget } from '../app/validation/index.js'
import { MESSAGES, DEFAULTS } from '../app/constants/index.js'

describe('smoke', () => {
  it('deepMerge merges nested objects', () => {
    const a = { x: 1, y: { z: 2 } }
    const b = { y: { w: 3 } }
    const c = deepMerge(a, b)
    expect(c).toEqual({ x: 1, y: { z: 2, w: 3 } })
  })

  it('parseSshTarget keeps a valid term and replaces an invalid one', () => {
    const cfg = { ssh: { port: DEFAULTS.SSH_PORT, term: DEFAULTS.SSH_TERM } }
    const valid = parseSshTarget({ host: 'example.com', term: 'vt100' }, cfg)
    const invalid = parseSshTarget({ host: 'example.com', term: 'bad term' }, cfg)
    expect(valid.ok && valid.value.term).toBe('vt100')
    expect(invalid.ok && invalid.value.term).toBe(DEFAULTS.SSH_TERM)
  })

  it('constants are present', () => {
    expect(MESSAGES.UNEXPECTED_ERROR).toBeTypeOf('string')
    expect(DEFAULTS.SSH_PORT).toBe(22)
  })
})
