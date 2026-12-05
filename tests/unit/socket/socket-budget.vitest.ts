// tests/unit/socket/socket-budget.vitest.ts
// Pure limits and decisions of the per-socket budget

import { describe, expect, it } from 'vitest'
import {
  admitExec,
  admitInput,
  admitLogin,
  decideOutputFlow,
  decideResize,
  isOutputDrained,
  measureQueuedOutputBytes,
  QUEUED_PACKET_OVERHEAD_BYTES,
  resolveSocketBudgetLimits
} from '../../../app/socket/socket-budget.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { STREAM_LIMITS } from '../../../app/constants/core.js'

const LIMITS = { outputHighWaterMark: 16_384, outputLowWaterMark: 4096 }

describe('resolveSocketBudgetLimits', () => {
  it('uses the defaults: 16 KiB high-water mark, 4 MiB input, 4 execs', () => {
    const limits = resolveSocketBudgetLimits(createCompleteDefaultConfig())
    expect(limits).toEqual({
      outputHighWaterMark: 16 * 1024,
      outputLowWaterMark: 4 * 1024,
      maxQueuedInputBytes: 4 * 1024 * 1024,
      maxConcurrentExecs: 4,
      resizeMinIntervalMs: STREAM_LIMITS.RESIZE_MIN_INTERVAL_MS,
      maxInputChunkBytes: 1024 * 1024,
      inputDirectWriteMark: 16 * 1024,
      inputFlushIntervalMs: STREAM_LIMITS.INPUT_FLUSH_INTERVAL_MS
    })
  })

  it('takes configured values', () => {
    const config = createCompleteDefaultConfig()
    config.ssh.socketHighWaterMark = 65_536
    config.ssh.maxQueuedInputBytes = 1024
    config.ssh.maxConcurrentExecs = 1
    expect(resolveSocketBudgetLimits(config)).toMatchObject({
      outputHighWaterMark: 65_536,
      outputLowWaterMark: 16_384,
      maxQueuedInputBytes: 1024,
      maxConcurrentExecs: 1
    })
  })

  it('falls back to defaults when ssh config is missing', () => {
    const limits = resolveSocketBudgetLimits({} as Parameters<typeof resolveSocketBudgetLimits>[0])
    expect(limits.maxConcurrentExecs).toBe(STREAM_LIMITS.MAX_CONCURRENT_EXECS)
  })
})

describe('measureQueuedOutputBytes', () => {
  it('counts packets a polling client has not fetched', () => {
    const conn = {
      transport: { name: 'polling' },
      writeBuffer: [
        { type: 'message', data: '451-["data",{"_placeholder":true,"num":0}]' },
        { type: 'message', data: Buffer.alloc(1000) },
        { type: 'message', data: new ArrayBuffer(500) },
        { type: 'ping' }
      ]
    }
    // Each packet also counts its overhead, so tiny packets are not free
    expect(measureQueuedOutputBytes(conn)).toBe(42 + 1000 + 500 + 4 * QUEUED_PACKET_OVERHEAD_BYTES)
  })

  it('adds the WebSocket buffer to unflushed packets', () => {
    const conn = {
      transport: { name: 'websocket', socket: { bufferedAmount: 7000 } },
      writeBuffer: [{ type: 'message', data: 'abc' }]
    }
    expect(measureQueuedOutputBytes(conn)).toBe(7003 + QUEUED_PACKET_OVERHEAD_BYTES)
  })

  it('reads the WebSocket buffer alone when there is no write buffer', () => {
    const conn = { transport: { name: 'websocket', socket: { bufferedAmount: 12 } } }
    expect(measureQueuedOutputBytes(conn)).toBe(12)
  })

  it('returns null when nothing can be measured', () => {
    expect(measureQueuedOutputBytes(undefined)).toBeNull()
    expect(measureQueuedOutputBytes(null)).toBeNull()
    expect(measureQueuedOutputBytes({ transport: { name: 'polling' } })).toBeNull()
    expect(measureQueuedOutputBytes({ transport: { name: 'websocket', socket: {} } })).toBeNull()
  })

  it('returns null when reading the connection throws', () => {
    const conn = {
      get writeBuffer(): unknown {
        throw new Error('gone')
      }
    }
    expect(measureQueuedOutputBytes(conn)).toBeNull()
  })
})

describe('decideOutputFlow', () => {
  it('pauses at the high-water mark and resumes below the low-water mark', () => {
    expect(decideOutputFlow(16_383, LIMITS, false)).toBe('none')
    expect(decideOutputFlow(16_384, LIMITS, false)).toBe('pause')
    expect(decideOutputFlow(4096, LIMITS, true)).toBe('none')
    expect(decideOutputFlow(4095, LIMITS, true)).toBe('resume')
    expect(decideOutputFlow(99_999, LIMITS, true)).toBe('none')
  })

  it('treats unmeasurable output as full', () => {
    expect(decideOutputFlow(null, LIMITS, false)).toBe('pause')
    expect(decideOutputFlow(null, LIMITS, true)).toBe('none')
  })

  it('isOutputDrained is true only below the low-water mark', () => {
    expect(isOutputDrained(0, LIMITS)).toBe(true)
    expect(isOutputDrained(4096, LIMITS)).toBe(false)
    expect(isOutputDrained(null, LIMITS)).toBe(false)
  })
})

describe('admitInput', () => {
  it('admits input that fits within the limit', () => {
    expect(admitInput(0, 100, 100)).toEqual({ ok: true, value: undefined })
    expect(admitInput(900, 100, 1000)).toEqual({ ok: true, value: undefined })
  })

  it('refuses input past the limit', () => {
    expect(admitInput(901, 100, 1000)).toEqual({
      ok: false,
      error: { queuedBytes: 901, incomingBytes: 100, limit: 1000 }
    })
    expect(admitInput(0, 1001, 1000).ok).toBe(false)
  })
})

describe('admitExec', () => {
  it('hands out slots up to the limit', () => {
    expect(admitExec(0, 2)).toEqual({ ok: true, value: 1 })
    expect(admitExec(1, 2)).toEqual({ ok: true, value: 2 })
    expect(admitExec(2, 2)).toEqual({ ok: false, error: { active: 2, limit: 2 } })
  })
})

describe('admitLogin', () => {
  it('starts a fresh login on a socket without a connection', () => {
    expect(admitLogin({ loginInFlight: false, hasConnection: false })).toEqual({ ok: true, value: 'fresh' })
  })

  it('replaces the current connection on a socket that has one', () => {
    expect(admitLogin({ loginInFlight: false, hasConnection: true })).toEqual({ ok: true, value: 'replace' })
  })

  it('refuses a login while another is in flight', () => {
    expect(admitLogin({ loginInFlight: true, hasConnection: false })).toEqual({
      ok: false,
      error: { reason: 'login_in_flight' }
    })
  })
})

describe('decideResize', () => {
  it('applies the first resize and any after the interval', () => {
    expect(decideResize(1000, null, 50)).toEqual({ kind: 'apply' })
    expect(decideResize(1050, 1000, 50)).toEqual({ kind: 'apply' })
  })

  it('defers a resize inside the interval until it ends', () => {
    expect(decideResize(1010, 1000, 50)).toEqual({ kind: 'defer', delayMs: 40 })
  })

  it('applies when the clock went backwards', () => {
    expect(decideResize(900, 1000, 50)).toEqual({ kind: 'apply' })
  })
})
