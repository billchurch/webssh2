// tests/unit/socket/terminal-input.vitest.ts
// Terminal input flow: straight-through writes while the peer keeps up,
// merged writes while it has a backlog, and a cap that counts the stream,
// the TCP socket and merged input together.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ByteAccumulator,
  createTerminalInput,
  readSshTransportQueue,
  readSshTransportSocket,
  readWritableLength,
  type InputSink,
  type TerminalInputOptions
} from '../../../app/socket/adapters/terminal-input.js'
import {
  admitInputChunk,
  canFlushInput,
  canWriteInputNow,
  totalQueuedInput
} from '../../../app/socket/socket-budget.js'

const KIB = 1024

interface FakeSink extends InputSink {
  writableLength: number
  readonly writes: Buffer[]
}

function createSink(): FakeSink {
  const writes: Buffer[] = []
  return {
    writableLength: 0,
    writes,
    write(chunk: Buffer): boolean {
      writes.push(chunk)
      return true
    }
  }
}

describe('input decisions', () => {
  it('writes straight through only with nothing merged and no backlog', () => {
    const idle = { pendingBytes: 0, streamBytes: 0, transportBytes: 0 }
    expect(canWriteInputNow(idle, 16 * KIB)).toBe(true)
    expect(canWriteInputNow({ ...idle, pendingBytes: 1 }, 16 * KIB)).toBe(false)
    expect(canWriteInputNow({ ...idle, streamBytes: 1 }, 16 * KIB)).toBe(false)
    expect(canWriteInputNow({ ...idle, transportBytes: 16 * KIB }, 16 * KIB)).toBe(false)
    expect(canWriteInputNow({ ...idle, transportBytes: 16 * KIB - 1 }, 16 * KIB)).toBe(true)
  })

  it('flushes merged input once stream and socket have drained', () => {
    expect(canFlushInput({ streamBytes: 0, transportBytes: 0 }, 16 * KIB)).toBe(true)
    expect(canFlushInput({ streamBytes: 5, transportBytes: 0 }, 16 * KIB)).toBe(false)
    expect(canFlushInput({ streamBytes: 0, transportBytes: 20 * KIB }, 16 * KIB)).toBe(false)
  })

  it('counts every place input waits', () => {
    expect(totalQueuedInput({ pendingBytes: 1, streamBytes: 2, transportBytes: 3 })).toBe(6)
  })

  it('caps one payload', () => {
    expect(admitInputChunk(1024, 1024).ok).toBe(true)
    expect(admitInputChunk(1025, 1024)).toEqual({
      ok: false,
      error: { incomingBytes: 1025, limit: 1024 }
    })
  })
})

describe('ByteAccumulator', () => {
  it('keeps many small chunks in one buffer, in order', () => {
    const accumulator = new ByteAccumulator()
    for (let i = 0; i < 10_000; i++) {
      accumulator.append(Buffer.from([i % 256]))
    }
    expect(accumulator).toHaveLength(10_000)
    const taken = accumulator.take()
    expect(taken).toHaveLength(10_000)
    expect(taken[9_999]).toBe(9_999 % 256)
    expect(accumulator).toHaveLength(0)
  })
})

const options = (sink: FakeSink, transport: () => number = () => 0): TerminalInputOptions => ({
  sink,
  transportQueuedBytes: transport,
  maxQueuedBytes: 4 * KIB,
  maxChunkBytes: 2 * KIB,
  directWriteMark: 1 * KIB,
  flushIntervalMs: 5
})

describe('createTerminalInput', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })


  it('writes keystrokes straight through while the peer keeps up', () => {
    const sink = createSink()
    const input = createTerminalInput(options(sink))

    expect(input.push('l').ok).toBe(true)
    expect(input.push('s').ok).toBe(true)

    expect(sink.writes.map((chunk) => chunk.toString())).toEqual(['l', 's'])
    input.destroy()
  })

  it('merges a flood of one-byte events into one write once the stream drains', () => {
    const sink = createSink()
    sink.writableLength = 100
    const input = createTerminalInput(options(sink))

    for (let i = 0; i < 1000; i++) {
      expect(input.push('y').ok).toBe(true)
    }
    expect(sink.writes).toHaveLength(0)
    expect(input.queuedBytes()).toBe(1100)

    sink.writableLength = 0
    vi.advanceTimersByTime(5)

    expect(sink.writes).toHaveLength(1)
    expect(sink.writes[0]?.toString()).toBe('y'.repeat(1000))
    input.destroy()
  })

  it('counts the TCP socket queue: a full socket trips the cap with an empty stream', () => {
    const sink = createSink()
    let transport = 0
    const input = createTerminalInput(options(sink, () => transport))

    expect(input.push('x'.repeat(2 * KIB)).ok).toBe(true)
    transport = 2 * KIB
    expect(input.push('x'.repeat(2 * KIB)).ok).toBe(true)
    const refused = input.push('x')

    expect(refused).toEqual({
      ok: false,
      error: { kind: 'queue_full', queuedBytes: 4 * KIB, incomingBytes: 1, limit: 4 * KIB }
    })
    input.destroy()
  })

  it('refuses a payload larger than the chunk limit', () => {
    const sink = createSink()
    const input = createTerminalInput(options(sink))

    const refused = input.push('x'.repeat(2 * KIB + 1))

    expect(refused.ok).toBe(false)
    expect(sink.writes).toHaveLength(0)
    input.destroy()
  })

  it('keeps order: nothing is written past merged input', () => {
    const sink = createSink()
    sink.writableLength = 1
    const input = createTerminalInput(options(sink))
    input.push('a')
    sink.writableLength = 0
    input.push('b')

    expect(sink.writes).toHaveLength(0)
    vi.advanceTimersByTime(5)
    expect(sink.writes.map((chunk) => chunk.toString())).toEqual(['ab'])
    input.destroy()
  })

  it('reports the queue while it drains, and stops once it is empty', () => {
    const sink = createSink()
    const reports: number[] = []
    sink.writableLength = 10
    const input = createTerminalInput({ ...options(sink), onQueueChange: (bytes) => reports.push(bytes) })
    input.push('z')
    sink.writableLength = 0
    vi.advanceTimersByTime(5)
    vi.advanceTimersByTime(50)

    expect(reports.at(-1)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    input.destroy()
  })

  it('survives a stream whose write throws', () => {
    const sink = createSink()
    sink.write = () => {
      throw new TypeError('closed')
    }
    const input = createTerminalInput(options(sink))

    expect(input.push('x').ok).toBe(true)
    input.destroy()
  })
})

describe('transport socket helpers', () => {
  it('reads writableLength from a socket-like value', () => {
    expect(readWritableLength({ writableLength: 42 })).toBe(42)
    expect(readWritableLength(null)).toBe(0)
    expect(readWritableLength({ writableLength: 'x' })).toBe(0)
  })

  it('adds the packets ssh2 holds back during a key exchange', () => {
    const client = {
      _sock: { writableLength: 10 },
      _protocol: { _queue: [Buffer.alloc(100), Buffer.alloc(50), 'not a packet'] }
    }
    expect(readSshTransportQueue(client)).toBe(160)
    expect(readSshTransportQueue({ _sock: { writableLength: 10 }, _protocol: {} })).toBe(10)
    expect(readSshTransportQueue(null)).toBe(0)
  })

  it("finds ssh2's TCP socket", () => {
    const sock = { writableLength: 7 }
    expect(readSshTransportSocket({ _sock: sock })).toBe(sock)
    expect(readSshTransportSocket({})).toBeNull()
    expect(readSshTransportSocket(undefined)).toBeNull()
  })
})
