// tests/unit/services/ssh/end-then-destroy.vitest.ts
// Ending an SSH connection: polite end first, then a hard close of the
// client and its TCP socket if the server never closes its side.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Client as SSH2Client } from 'ssh2'
import { endThenDestroy } from '../../../../app/services/ssh/ssh-service.js'

afterEach(() => {
  vi.useRealTimers()
})

function fakeClient(): EventEmitter & { end: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; _sock: { destroy: ReturnType<typeof vi.fn> } } {
  return Object.assign(new EventEmitter(), {
    end: vi.fn(),
    destroy: vi.fn(),
    _sock: { destroy: vi.fn() }
  })
}

describe('endThenDestroy', () => {
  it('destroys the client and its socket when the server does not close in time', () => {
    vi.useFakeTimers()
    const client = fakeClient()
    endThenDestroy(client as unknown as SSH2Client, 2000)

    expect(client.end).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1999)
    expect(client._sock.destroy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(client.destroy).toHaveBeenCalledTimes(1)
    expect(client._sock.destroy).toHaveBeenCalledTimes(1)
  })

  it('leaves a connection that closed in time alone', () => {
    vi.useFakeTimers()
    const client = fakeClient()
    endThenDestroy(client as unknown as SSH2Client, 2000)
    client.emit('close')
    vi.advanceTimersByTime(5000)

    expect(client._sock.destroy).not.toHaveBeenCalled()
  })

  it('destroys at once when end() throws', () => {
    const client = fakeClient()
    client.end.mockImplementation(() => {
      throw new Error('gone')
    })
    endThenDestroy(client as unknown as SSH2Client, 2000)

    expect(client._sock.destroy).toHaveBeenCalledTimes(1)
  })
})
