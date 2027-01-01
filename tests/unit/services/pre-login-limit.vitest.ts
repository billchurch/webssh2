// tests/unit/services/pre-login-limit.vitest.ts
// The pre-login message limit: which transport field it sets, the packet
// backstop, the lift after login, and config.

import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  PreLoginLimit,
  limitTransport,
  packetPayloadBytes,
  countPollingBodyReads,
  resolvePreLoginCapacity,
  resolvePreLoginMaxBytes
} from '../../../app/services/pre-login-limit.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ConfigSchema } from '../../../app/schemas/config-schema.js'

const FULL = 1_000_000
const SMALL = 1000

const pollingTransport = (): { maxHttpBufferSize: number } => ({ maxHttpBufferSize: FULL })
const wsTransport = (): { socket: { _receiver: { _maxPayload: number } } } => ({
  socket: { _receiver: { _maxPayload: FULL } }
})

/** A polling transport as Engine.IO 6.6.13 builds it: its limits in its own `opts` */
const pollingWithOpts = (): { name: string; opts: { maxHttpBufferSize: number; maxBufferedChunks: number } } => ({
  name: 'polling',
  opts: { maxHttpBufferSize: FULL, maxBufferedChunks: 10_000 }
})

class FakeConnection extends EventEmitter {
  readonly close = vi.fn()
  constructor(public transport: unknown) {
    super()
  }
}

function attached(transport: unknown): { limit: PreLoginLimit; connection: FakeConnection } {
  const limit = new PreLoginLimit(SMALL)
  const engine = Object.assign(new EventEmitter(), { opts: { maxHttpBufferSize: FULL } })
  limit.attach(engine)
  const connection = new FakeConnection(transport)
  engine.emit('connection', connection)
  return { limit, connection }
}

describe('limitTransport', () => {
  it("sets a polling transport's body limit or the ws receiver's payload limit", () => {
    const polling = pollingTransport()
    expect(limitTransport(polling, SMALL)).toBe(true)
    expect(polling.maxHttpBufferSize).toBe(SMALL)
    const ws = wsTransport()
    expect(limitTransport(ws, SMALL)).toBe(true)
    expect(ws.socket._receiver._maxPayload).toBe(SMALL)
    expect(limitTransport({}, SMALL)).toBe(false)
    expect(limitTransport(null, SMALL)).toBe(false)
  })
})

describe('limitTransport on Engine.IO 6.6.13 transports', () => {
  it("sets a polling transport's own options: body size and buffered reads", () => {
    const polling = pollingWithOpts()
    expect(limitTransport(polling, SMALL, { chunks: 256, fragments: 128 })).toBe(true)
    expect(polling.opts).toEqual({ maxHttpBufferSize: SMALL, maxBufferedChunks: 256 })
    expect(limitTransport(polling, FULL)).toBe(true)
    expect(polling.opts).toEqual({ maxHttpBufferSize: FULL, maxBufferedChunks: 256 })
  })

  it("sets a WebSocket transport's receiver, not its options", () => {
    const ws = {
      name: 'websocket',
      opts: { maxHttpBufferSize: FULL },
      socket: { _receiver: { _maxPayload: FULL } }
    }
    expect(limitTransport(ws, SMALL)).toBe(true)
    expect(ws.socket._receiver._maxPayload).toBe(SMALL)
    expect(ws.opts.maxHttpBufferSize).toBe(FULL)
  })

  it('raises the limit on login', () => {
    const polling = pollingWithOpts()
    const { limit, connection } = attached(polling)
    expect(polling.opts.maxHttpBufferSize).toBe(SMALL)
    limit.lift(connection)
    expect(polling.opts.maxHttpBufferSize).toBe(FULL)
  })
})

describe('packetPayloadBytes', () => {
  it('counts strings in UTF-8 and binary by length', () => {
    expect(packetPayloadBytes('€')).toBe(3)
    expect(packetPayloadBytes(Buffer.alloc(7))).toBe(7)
    expect(packetPayloadBytes(new ArrayBuffer(5))).toBe(5)
    expect(packetPayloadBytes(undefined)).toBe(0)
  })
})

describe('PreLoginLimit', () => {
  it('limits a new connection and every transport it upgrades to, until login', () => {
    const polling = pollingTransport()
    const { limit, connection } = attached(polling)
    expect(polling.maxHttpBufferSize).toBe(SMALL)
    const ws = wsTransport()
    connection.emit('upgrading', ws)
    expect(ws.socket._receiver._maxPayload).toBe(SMALL)
    connection.transport = ws
    expect(limit.isLimited(connection)).toBe(true)

    limit.lift(connection)
    expect(ws.socket._receiver._maxPayload).toBe(FULL)
    expect(limit.isLimited(connection)).toBe(false)
    const later = wsTransport()
    connection.emit('upgrade', later)
    expect(later.socket._receiver._maxPayload).toBe(FULL)
  })

  it('closes a connection whose decoded packet is over the limit, only before login', () => {
    const { limit, connection } = attached({})
    connection.emit('packet', { data: 'x'.repeat(SMALL) })
    expect(connection.close).not.toHaveBeenCalled()
    connection.emit('packet', { data: 'x'.repeat(SMALL + 1) })
    expect(connection.close).toHaveBeenCalledTimes(1)

    const other = attached({})
    other.limit.lift(other.connection)
    other.connection.emit('packet', { data: 'x'.repeat(SMALL + 1) })
    expect(other.connection.close).not.toHaveBeenCalled()
    expect(limit.isLimited(connection)).toBe(true)
  })

  it('leaves a connection alone when the server limit is not larger', () => {
    const limit = new PreLoginLimit(FULL)
    const engine = Object.assign(new EventEmitter(), { opts: { maxHttpBufferSize: FULL } })
    limit.attach(engine)
    const polling = pollingTransport()
    const connection = new FakeConnection(polling)
    engine.emit('connection', connection)
    expect(polling.maxHttpBufferSize).toBe(FULL)
    expect(limit.isLimited(connection)).toBe(false)
  })
})

describe('the server-wide message size', () => {
  it('is the pre-login limit, so every new transport starts there', () => {
    expect(new PreLoginLimit(SMALL, FULL).serverMaxHttpBufferSize()).toBe(SMALL)
    expect(new PreLoginLimit(2 * FULL, FULL).serverMaxHttpBufferSize()).toBe(FULL)
  })
})

describe('pre-login limit config', () => {
  it('defaults to 128 KiB and maps its environment variable', () => {
    expect(resolvePreLoginMaxBytes(createCompleteDefaultConfig())).toBe(128 * 1024)
    expect(mapEnvironmentVariables({ WEBSSH2_SSH_MAX_PRE_LOGIN_MESSAGE_BYTES: '65536' }))
      .toMatchObject({ ssh: { maxPreLoginMessageBytes: 65_536 } })
  })

  it('rejects a limit too small for a login', () => {
    const config = createCompleteDefaultConfig()
    expect(ConfigSchema.safeParse({ ...config, ssh: { ...config.ssh, maxPreLoginMessageBytes: 100 } }).success)
      .toBe(false)
  })
})

describe('connections that have not logged in', () => {
  const MIB = 1024 * 1024

  it('derives the room from memory at four pre-login messages each, at least 64', () => {
    const config = createCompleteDefaultConfig()
    expect(resolvePreLoginCapacity(config, 512 * MIB)).toBe(256)
    expect(resolvePreLoginCapacity(config, 1024 * MIB)).toBe(512)
    expect(resolvePreLoginCapacity(config, 4096 * MIB)).toBe(2048)
    expect(resolvePreLoginCapacity(config, 16 * MIB)).toBe(64)
    expect(resolvePreLoginCapacity({ ssh: { maxPreLoginSockets: 10 } }, 1024 * MIB)).toBe(10)
    expect(mapEnvironmentVariables({ WEBSSH2_SSH_MAX_PRE_LOGIN_SOCKETS: '300' }))
      .toMatchObject({ ssh: { maxPreLoginSockets: 300 } })
  })

  it('counts each connection until it logs in or closes, and closes one past the room', () => {
    const limit = new PreLoginLimit(SMALL, FULL, 2)
    const engine = new EventEmitter()
    limit.attach(engine)
    const a = new FakeConnection(pollingTransport())
    const b = new FakeConnection(pollingTransport())
    engine.emit('connection', a)
    engine.emit('connection', b)
    expect(limit.hasRoom()).toBe(false)
    const raced = new FakeConnection(pollingTransport())
    engine.emit('connection', raced)
    expect(raced.close).toHaveBeenCalledTimes(1)
    raced.emit('close')

    limit.lift(a)
    expect(limit.openBeforeLogin()).toBe(1)
    a.emit('close')
    expect(limit.openBeforeLogin()).toBe(1)
    b.emit('close')
    b.emit('close')
    expect(limit.openBeforeLogin()).toBe(0)
    expect(limit.hasRoom()).toBe(true)
  })
})

describe('room for new connections and quiet ones', () => {
  it('closes the oldest connection without a login to make room, never a logged-in one', () => {
    const limit = new PreLoginLimit(SMALL, FULL, 2)
    const engine = new EventEmitter()
    limit.attach(engine)
    const loggedIn = new FakeConnection(pollingTransport())
    const oldest = new FakeConnection(pollingTransport())
    const newer = new FakeConnection(pollingTransport())
    engine.emit('connection', loggedIn)
    limit.lift(loggedIn)
    engine.emit('connection', oldest)
    engine.emit('connection', newer)
    expect(limit.hasRoom()).toBe(false)
    expect(limit.makeRoom()).toBe(true)
    expect(oldest.close).toHaveBeenCalledTimes(1)
    expect(loggedIn.close).not.toHaveBeenCalled()
    expect(limit.openBeforeLogin()).toBe(1)
    expect(limit.makeRoom()).toBe(true)
    expect(newer.close).toHaveBeenCalledTimes(1)
    expect(limit.makeRoom()).toBe(false)
  })

  it('closes a connection without a login that sends nothing for the ping interval plus 20 s', () => {
    vi.useFakeTimers()
    try {
      const limit = new PreLoginLimit(SMALL, FULL)
      const engine = Object.assign(new EventEmitter(), { opts: { pingInterval: 1000 } })
      limit.attach(engine)
      const quiet = new FakeConnection(pollingTransport())
      const talking = new FakeConnection(pollingTransport())
      engine.emit('connection', quiet)
      engine.emit('connection', talking)
      vi.advanceTimersByTime(15_000)
      talking.emit('packet', { data: 'pong' })
      vi.advanceTimersByTime(7000)
      expect(quiet.close).toHaveBeenCalledTimes(1)
      expect(talking.close).not.toHaveBeenCalled()
      limit.lift(talking)
      vi.advanceTimersByTime(60_000)
      expect(talking.close).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("sets a WebSocket receiver's read and fragment limits with its size limit", () => {
    const ws = { socket: { _receiver: { _maxPayload: FULL, _maxBufferedChunks: 262_144, _maxFragments: 16_384 } } }
    expect(limitTransport(ws, SMALL, { chunks: 256, fragments: 128 })).toBe(true)
    expect(ws.socket._receiver).toEqual({ _maxPayload: SMALL, _maxBufferedChunks: 256, _maxFragments: 128 })
  })
})

describe('countPollingBodyReads', () => {
  it('destroys a request body past its reads, after Engine.IO took the request', () => {
    const handled: unknown[] = []
    const transport = {
      name: 'polling',
      onDataRequest: (req: unknown) => {
        handled.push(req)
      }
    }
    let limit = 3
    expect(countPollingBodyReads(transport, () => limit)).toBe(true)
    const destroy = vi.fn()
    const req = Object.assign(new EventEmitter(), { socket: { destroy } })
    transport.onDataRequest(req)
    expect(handled).toEqual([req])
    for (let i = 0; i < 3; i++) {
      req.emit('data', 'x')
    }
    expect(destroy).not.toHaveBeenCalled()
    req.emit('data', 'x')
    expect(destroy).toHaveBeenCalledTimes(1)

    limit = 100
    const next = Object.assign(new EventEmitter(), { socket: { destroy: vi.fn() } })
    transport.onDataRequest(next)
    for (let i = 0; i < 50; i++) {
      next.emit('data', 'x')
    }
    expect(next.socket.destroy).not.toHaveBeenCalled()
    expect(countPollingBodyReads({ name: 'websocket', onDataRequest: vi.fn() }, () => 1)).toBe(false)
  })
})
