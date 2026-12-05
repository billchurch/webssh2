// tests/unit/services/ssh/late-callback-guard.vitest.ts
// Keyboard-interactive answers from the browser must never reach ssh2 after
// the connection closed, more than once, or as a thrown error.

import { describe, it, expect, vi } from 'vitest'
import { guardLateCallback } from '../../../../app/services/ssh/late-callback-guard.js'

describe('guardLateCallback', () => {
  it('passes the first answer through while the connection is open', () => {
    const finish = vi.fn()
    const dropped = vi.fn()
    const answer = guardLateCallback(finish, () => false, dropped)
    answer(['secret'])
    answer(['again'])
    expect(finish).toHaveBeenCalledTimes(1)
    expect(finish).toHaveBeenCalledWith(['secret'])
    expect(dropped).toHaveBeenCalledWith('repeat')
  })

  it('drops an answer that arrives after the connection closed', () => {
    const finish = vi.fn()
    const dropped = vi.fn()
    guardLateCallback(finish, () => true, dropped)(['late'])
    expect(finish).not.toHaveBeenCalled()
    expect(dropped).toHaveBeenCalledWith('closed')
  })

  it('never lets a throwing callback escape', () => {
    const dropped = vi.fn()
    const answer = guardLateCallback(
      () => {
        throw new TypeError('protocol is gone')
      },
      () => false,
      dropped
    )
    expect(() => { answer([]) }).not.toThrow()
    expect(dropped).toHaveBeenCalledWith('threw')
  })
})
