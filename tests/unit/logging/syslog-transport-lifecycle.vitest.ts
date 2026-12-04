// tests/unit/logging/syslog-transport-lifecycle.vitest.ts
// The syslog transport writes each record at most once under backpressure,
// counts what it drops, reconnects with a bounded back-off only while records
// wait, and releases its connection and timers on close().

import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createSyslogTransport,
  DROP_REPORT_INTERVAL_MS,
  type SyslogTransport,
  type SyslogTransportOptions
} from '../../../app/logging/syslog-transport.js'
import { TEST_NETWORK, TEST_PORTS } from '../../test-constants.js'

/** A socket whose write() reports backpressure until the test drains it. */
class ControlledSocket extends EventEmitter {
  public readonly writes: string[] = []
  public blocked = false
  public ended = false
  public destroyed = false

  write(chunk: string): boolean {
    this.writes.push(chunk)
    return !this.blocked
  }

  drain(): void {
    this.blocked = false
    this.emit('drain')
  }

  end(): this {
    this.ended = true
    return this
  }

  destroy(): this {
    this.destroyed = true
    return this
  }
}

const recordFor = (index: number): string =>
  JSON.stringify({
    ts: '2025-03-04T05:06:07.890Z',
    level: 'info',
    event: 'auth_attempt',
    username: `user${String(index).padStart(5, '0')}`
  })

const userOf = (frame: string): string | undefined => /user\d{5}/.exec(frame)?.[0]

const transports: SyslogTransport[] = []

afterEach(() => {
  for (const transport of transports.splice(0)) {
    transport.close()
  }
  vi.useRealTimers()
})

const createTransport = (
  overrides: Partial<SyslogTransportOptions> & Pick<SyslogTransportOptions, 'socketFactory'>
): SyslogTransport => {
  const result = createSyslogTransport({
    host: TEST_NETWORK.LOOPBACK_IP,
    port: TEST_PORTS.syslog,
    reportError: () => { /* keep test output quiet */ },
    ...overrides
  })
  if (!result.ok) {
    throw result.error
  }
  transports.push(result.value)
  return result.value
}

describe('syslog transport under backpressure', () => {
  it('writes each record once when the connection reports backpressure', () => {
    const socket = new ControlledSocket()
    const transport = createTransport({
      bufferSize: 100,
      socketFactory: () => socket as unknown as Socket
    })

    socket.blocked = true
    for (let i = 0; i < 50; i += 1) {
      expect(transport.publish(recordFor(i)).ok).toBe(true)
    }

    // The first write was buffered by the socket; the rest wait for drain
    expect(socket.writes).toHaveLength(1)
    expect(transport.stats().queued).toBe(49)

    transport.flush()
    expect(socket.writes).toHaveLength(1)

    socket.drain()
    const users = socket.writes.map(userOf)
    expect(users).toHaveLength(50)
    expect(new Set(users).size).toBe(50)
    expect(transport.stats()).toMatchObject({ sent: 50, dropped: 0, queued: 0 })
  })

  it('does not rewrite a record that is larger than the socket buffer', () => {
    const socket = new ControlledSocket()
    const transport = createTransport({ socketFactory: () => socket as unknown as Socket })

    socket.blocked = true
    transport.publish(recordFor(1))
    socket.emit('drain')
    socket.emit('drain')
    transport.flush()

    expect(socket.writes).toHaveLength(1)
  })

  it('drops and counts records once the queue is full', () => {
    vi.useFakeTimers()
    const socket = new ControlledSocket()
    const reported: string[] = []
    const transport = createTransport({
      bufferSize: 10,
      socketFactory: () => socket as unknown as Socket,
      reportError: (message) => { reported.push(message) }
    })

    socket.blocked = true
    const results = Array.from({ length: 30 }, (_, i) => transport.publish(recordFor(i)).ok)

    // 1 written, 10 queued, 19 refused
    expect(results.filter((accepted) => !accepted)).toHaveLength(19)
    expect(transport.stats()).toMatchObject({ sent: 1, queued: 10, dropped: 19 })

    socket.drain()
    expect(socket.writes).toHaveLength(11)
    expect(new Set(socket.writes.map(userOf)).size).toBe(11)

    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)
    expect(reported).toEqual([
      'Syslog transport dropped 19 record(s) (19 in total): queue full or transport closed'
    ])
  })
})

const blockedTransport = (
  reported: string[]
): { transport: SyslogTransport; socket: ControlledSocket } => {
  const socket = new ControlledSocket()
  socket.blocked = true
  const transport = createTransport({
    bufferSize: 2,
    socketFactory: () => socket as unknown as Socket,
    reportError: (message) => { reported.push(message) }
  })
  return { transport, socket }
}

describe('syslog transport drop reporting', () => {
  it('reports a burst of drops followed by idle, without further activity', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    const { transport } = blockedTransport(reported)

    for (let i = 0; i < 10; i += 1) {
      transport.publish(recordFor(i))
    }
    // Nothing else happens: no drain, no publish, no flush
    expect(reported).toEqual([])
    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)

    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('dropped 7 record(s)')
    expect(transport.stats().dropped).toBe(7)
  })

  it('is not suppressed by the connection-error rate limit', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    let attempts = 0
    const transport = createTransport({
      bufferSize: 1,
      socketFactory: (): Socket => {
        attempts += 1
        throw new Error('connect ECONNREFUSED')
      },
      reportError: (message) => { reported.push(message) }
    })
    expect(attempts).toBe(1)

    // The connection error above used up the error allowance for 30 s
    for (let i = 0; i < 5; i += 1) {
      transport.publish(recordFor(i))
    }
    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)

    expect(reported.filter((line) => line.includes('dropped 4 record(s)'))).toHaveLength(1)
  })

  it('reports separate bursts separately, with a running total', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    const { transport } = blockedTransport(reported)

    for (let i = 0; i < 5; i += 1) {
      transport.publish(recordFor(i))
    }
    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)
    transport.publish(recordFor(99))
    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)

    expect(reported).toEqual([
      'Syslog transport dropped 2 record(s) (2 in total): queue full or transport closed',
      'Syslog transport dropped 1 record(s) (3 in total): queue full or transport closed'
    ])
  })

  it('reports pending drops at close() without waiting', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    const { transport } = blockedTransport(reported)

    for (let i = 0; i < 6; i += 1) {
      transport.publish(recordFor(i))
    }
    transport.close()

    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('dropped 3 record(s)')
    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)
    expect(reported).toHaveLength(1)
  })

  it('counts and reports records still queued when it closes without a connection', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    const transport = createTransport({
      socketFactory: (): Socket => {
        throw new Error('connect ECONNREFUSED')
      },
      reportError: (message) => { reported.push(message) }
    })
    transport.publish(recordFor(1))
    transport.publish(recordFor(2))

    transport.close()

    expect(transport.stats().dropped).toBe(2)
    expect(reported.some((line) => line.includes('dropped 2 record(s)'))).toBe(true)
  })

  it('reports records refused after close', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    const { transport } = blockedTransport(reported)
    transport.close()

    transport.publish(recordFor(1))
    vi.advanceTimersByTime(DROP_REPORT_INTERVAL_MS)

    expect(reported).toEqual([
      'Syslog transport dropped 1 record(s) (1 in total): queue full or transport closed'
    ])
  })
})

describe('syslog transport connection lifecycle', () => {
  it('closes its connection and stops sending on close()', () => {
    const socket = new ControlledSocket()
    const factory = vi.fn(() => socket as unknown as Socket)
    const transport = createTransport({ socketFactory: factory })

    transport.publish(recordFor(1))
    expect(transport.close().ok).toBe(true)

    expect(socket.ended).toBe(true)
    expect(transport.stats().connected).toBe(false)

    const afterClose = transport.publish(recordFor(2))
    expect(afterClose.ok).toBe(false)
    expect(transport.stats().dropped).toBe(1)
    expect(socket.writes).toHaveLength(1)
    expect(factory).toHaveBeenCalledTimes(1)
  })

  it('sends what is still queued when it closes', () => {
    const socket = new ControlledSocket()
    const transport = createTransport({ socketFactory: () => socket as unknown as Socket })

    socket.blocked = true
    transport.publish(recordFor(1))
    transport.publish(recordFor(2))
    transport.close()

    expect(socket.writes.map(userOf)).toEqual(['user00001', 'user00002'])
    expect(socket.ended).toBe(true)
  })

  it('does not reconnect while nothing is waiting to be sent', () => {
    vi.useFakeTimers()
    const sockets: ControlledSocket[] = []
    const factory = vi.fn(() => {
      const socket = new ControlledSocket()
      sockets.push(socket)
      return socket as unknown as Socket
    })
    const transport = createTransport({ socketFactory: factory })

    sockets[0]?.emit('close')
    vi.advanceTimersByTime(120_000)

    expect(factory).toHaveBeenCalledTimes(1)
    expect(transport.stats().connected).toBe(false)

    // The next record opens the connection again
    transport.publish(recordFor(1))
    expect(factory).toHaveBeenCalledTimes(2)
    expect(sockets[1]?.writes).toHaveLength(1)
  })

  it('backs off between connection attempts while the collector is unreachable', () => {
    vi.useFakeTimers()
    const reported: string[] = []
    const factory = vi.fn((): Socket => {
      throw new Error('connect ECONNREFUSED')
    })
    const transport = createTransport({
      socketFactory: factory,
      reconnectDelayMs: 1_000,
      maxReconnectDelayMs: 8_000,
      flushIntervalMs: 10,
      reportError: (message) => { reported.push(message) }
    })

    // A burst of records must not trigger a connection attempt each
    for (let i = 0; i < 100; i += 1) {
      transport.publish(recordFor(i))
    }
    expect(factory).toHaveBeenCalledTimes(1)

    // Back-off 1 s, 2 s, 4 s, 8 s, 8 s ... over 60 s: at most 1 + 10 attempts
    vi.advanceTimersByTime(60_000)
    const attempts = factory.mock.calls.length
    expect(attempts).toBeGreaterThan(3)
    expect(attempts).toBeLessThanOrEqual(11)

    // Errors are reported at most once per 30 s
    expect(reported.length).toBeLessThanOrEqual(3)

    transport.close()
    vi.advanceTimersByTime(60_000)
    expect(factory.mock.calls).toHaveLength(attempts)
    expect(vi.getTimerCount()).toBe(0)
  })
})
