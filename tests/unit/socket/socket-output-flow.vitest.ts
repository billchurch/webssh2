// tests/unit/socket/socket-output-flow.vitest.ts
// Output flow control on any transport, and exec's wait for drained output

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  createOutputDrainWaiter,
  createOutputFlowController,
  waitForOutputDrain
} from '../../../app/socket/adapters/socket-output-flow.js'
import { QUEUED_PACKET_OVERHEAD_BYTES } from '../../../app/socket/socket-budget.js'

const LIMITS = { outputHighWaterMark: 1000, outputLowWaterMark: 250 }

interface FakeConn extends EventEmitter {
  transport: { name: string }
  writeBuffer: Array<{ type: string; data?: unknown }>
}

/** A polling Engine.IO connection whose write buffer the test fills */
function pollingConn(queued: number): FakeConn {
  const conn = new EventEmitter() as FakeConn
  conn.transport = { name: 'polling' }
  conn.writeBuffer = queued > 0 ? [{ type: 'message', data: Buffer.alloc(queued) }] : []
  return conn
}

function setQueued(conn: FakeConn, queued: number): void {
  conn.writeBuffer = queued > 0 ? [{ type: 'message', data: Buffer.alloc(queued) }] : []
}

const source = (): { pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn> } => ({
  pause: vi.fn(),
  resume: vi.fn()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createOutputFlowController', () => {
  it('pauses a polling client\'s stream at the high-water mark', () => {
    const conn = pollingConn(1000)
    const stream = source()
    const flow = createOutputFlowController({ getConn: () => conn, source: stream, limits: LIMITS })

    flow.afterEmit()

    expect(stream.pause).toHaveBeenCalledTimes(1)
    expect(flow.isPaused()).toBe(true)
    flow.destroy()
  })

  it('leaves the stream flowing below the high-water mark', () => {
    const conn = pollingConn(999 - QUEUED_PACKET_OVERHEAD_BYTES)
    const stream = source()
    const flow = createOutputFlowController({ getConn: () => conn, source: stream, limits: LIMITS })

    flow.afterEmit()

    expect(stream.pause).not.toHaveBeenCalled()
    flow.destroy()
  })

  it('resumes on drain once the queue is below the low-water mark', () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    const stream = source()
    const flow = createOutputFlowController({ getConn: () => conn, source: stream, limits: LIMITS })
    flow.afterEmit()

    setQueued(conn, 500)
    conn.emit('drain')
    expect(stream.resume).not.toHaveBeenCalled()

    setQueued(conn, 0)
    conn.emit('drain')
    expect(stream.resume).toHaveBeenCalledTimes(1)
    expect(flow.isPaused()).toBe(false)
    flow.destroy()
  })

  it('resumes on the timer when no drain arrives', () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    const stream = source()
    const flow = createOutputFlowController({ getConn: () => conn, source: stream, limits: LIMITS })
    flow.afterEmit()

    setQueued(conn, 0)
    vi.advanceTimersByTime(50)

    expect(stream.resume).toHaveBeenCalledTimes(1)
    flow.destroy()
  })

  it('stays paused while the queue cannot be measured', () => {
    vi.useFakeTimers()
    const conn = new EventEmitter()
    const stream = source()
    const flow = createOutputFlowController({
      getConn: () => conn,
      source: stream,
      limits: LIMITS
    })

    flow.afterEmit()
    vi.advanceTimersByTime(500)

    expect(stream.pause).toHaveBeenCalledTimes(1)
    expect(stream.resume).not.toHaveBeenCalled()
    flow.destroy()
  })

  it('does not resume a stream another limit still holds', () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    const stream = source()
    const flow = createOutputFlowController({
      getConn: () => conn,
      source: stream,
      limits: LIMITS,
      isHeldElsewhere: () => true
    })
    flow.afterEmit()

    setQueued(conn, 0)
    conn.emit('drain')

    expect(flow.isPaused()).toBe(false)
    expect(stream.resume).not.toHaveBeenCalled()
    flow.destroy()
  })

  it('stops checking after destroy', () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    const stream = source()
    const flow = createOutputFlowController({ getConn: () => conn, source: stream, limits: LIMITS })
    flow.afterEmit()
    flow.destroy()

    setQueued(conn, 0)
    conn.emit('drain')
    vi.advanceTimersByTime(500)

    expect(stream.resume).not.toHaveBeenCalled()
    expect(conn.listenerCount('drain')).toBe(0)
  })
})

describe('waitForOutputDrain', () => {
  it('resolves at once when the queue is already low', async () => {
    const conn = pollingConn(0)
    await expect(waitForOutputDrain(() => conn, LIMITS, () => false)).resolves.toBeUndefined()
  })

  it('waits for the queue to drain', async () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    let resolved = false
    const waiting = waitForOutputDrain(() => conn, LIMITS, () => false).then(() => {
      resolved = true
    })

    await vi.advanceTimersByTimeAsync(200)
    expect(resolved).toBe(false)

    setQueued(conn, 0)
    conn.emit('drain')
    await waiting
    expect(resolved).toBe(true)
    expect(conn.listenerCount('drain')).toBe(0)
  })

  it('resolves when the socket closes', async () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    let closed = false
    const waiting = waitForOutputDrain(() => conn, LIMITS, () => closed)

    closed = true
    await vi.advanceTimersByTimeAsync(50)
    await expect(waiting).resolves.toBeUndefined()
  })

  it('resolves when the connection is gone', async () => {
    await expect(waitForOutputDrain(() => null, LIMITS, () => false)).resolves.toBeUndefined()
  })
})

describe('createOutputDrainWaiter', () => {
  it('resolves at once below the high-water mark', async () => {
    const conn = pollingConn(500)
    const waiter = createOutputDrainWaiter(() => conn, LIMITS, () => false)

    await expect(waiter.wait()).resolves.toBeUndefined()
    waiter.destroy()
  })

  it('holds a sender while a polling client has not fetched its output', async () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    const waiter = createOutputDrainWaiter(() => conn, LIMITS, () => false)
    let done = false
    const waiting = waiter.wait().then(() => {
      done = true
    })

    await vi.advanceTimersByTimeAsync(500)
    expect(done).toBe(false)

    setQueued(conn, 100)
    await vi.advanceTimersByTimeAsync(60)
    await waiting
    expect(done).toBe(true)
    waiter.destroy()
  })

  it('releases a pending wait when destroyed (cancel or disconnect)', async () => {
    vi.useFakeTimers()
    const conn = pollingConn(5000)
    const waiter = createOutputDrainWaiter(() => conn, LIMITS, () => false)
    const waiting = waiter.wait()

    waiter.destroy()

    await expect(waiting).resolves.toBeUndefined()
    await expect(waiter.wait()).resolves.toBeUndefined()
  })

  it('treats output it cannot measure as full', async () => {
    vi.useFakeTimers()
    const conn = new EventEmitter()
    const waiter = createOutputDrainWaiter(() => conn, LIMITS, () => false)
    let done = false
    void waiter.wait().then(() => {
      done = true
    })

    await vi.advanceTimersByTimeAsync(200)
    expect(done).toBe(false)
    waiter.destroy()
  })
})
