/**
 * Smaller inbound message limit until a socket has logged in.
 *
 * Terminal pastes need Socket.IO's 1 MB message size once a socket has
 * logged in, but a connection that never logs in has no use for it. The
 * Engine.IO server's maxHttpBufferSize is therefore the pre-login limit
 * (`serverMaxHttpBufferSize()`), which every new WebSocket, including an
 * upgrade probe of a polling session, and every polling transport start
 * with; a login raises it on that connection's transport. An over-long
 * message is refused while it arrives rather than after it was buffered:
 *
 * - WebSocket: the `ws` receiver's payload limit for this connection, which
 *   `ws` checks against each frame's declared length (and the running total
 *   of a fragmented message) before it buffers the payload. Past it `ws`
 *   closes the WebSocket (1009) and Engine.IO closes the connection. The
 *   TCP reads and the fragments one message may arrive in are limited the
 *   same way (1008).
 * - HTTP long-polling: the transport's maxHttpBufferSize (in its `opts`
 *   from Engine.IO 6.6.13), which Engine.IO checks while it reads a POST
 *   body; past it the request is answered 413 and its body dropped.
 * - Any transport, as a backstop: a decoded packet over the limit closes
 *   the connection.
 *
 * A login raises the limit to `fullBytes` on the connection's transport, and
 * on a transport it upgrades to later (once the probe arrives). `ws` keeps its limit in a
 * private field; when it is not where expected the packet check still
 * applies.
 *
 * @module services/pre-login-limit
 */

import type { Config } from '../types/config.js'
import {
  CONNECTION_LIMITS,
  MESSAGE_PIECES,
  PRE_LOGIN_MESSAGE_PIECES,
  type MessagePieceLimits
} from '../constants/core.js'

/** Socket.IO's default maxHttpBufferSize, when the server's cannot be read */
const DEFAULT_MAX_HTTP_BUFFER_SIZE = 1e6

/** What the limit needs from an Engine.IO connection */
export interface PreLoginConnection {
  readonly transport: unknown
  on(event: 'upgrading' | 'upgrade', listener: (transport: unknown) => void): unknown
  on(event: 'packet', listener: (packet: { readonly data?: unknown }) => void): unknown
  on(event: 'close', listener: () => void): unknown
  /** `discard`: drop what is queued and close now, not after the client fetched it */
  close(discard?: boolean): unknown
}

/** What the limit needs from an Engine.IO server */
export interface PreLoginEngine {
  on(event: 'connection', listener: (connection: PreLoginConnection) => void): unknown
}

/** Bytes a decoded packet's payload takes. Pure function. */
export function packetPayloadBytes(data: unknown): number {
  if (typeof data === 'string') {
    return Buffer.byteLength(data)
  }
  if (Buffer.isBuffer(data) || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return data.byteLength
  }
  return 0
}

/**
 * Connections that have not logged in, at most: `ssh.maxPreLoginSockets`
 * when set above 0, else CONNECTION_LIMITS.PRE_LOGIN_MEMORY_PERCENT of the
 * memory limit divided by what one may hold at worst (4 messages of the
 * pre-login size: an upgrade probe, one closing, a polling request body,
 * and the connection itself). At least 64. Pure function.
 */
export function resolvePreLoginCapacity(
  config: { readonly ssh?: Partial<Config['ssh']> | undefined },
  memoryLimitBytes: number
): number {
  const configured = config.ssh?.maxPreLoginSockets ?? 0
  if (configured > 0) {
    return configured
  }
  const perConnection = CONNECTION_LIMITS.PRE_LOGIN_WORST_MESSAGES * resolvePreLoginMaxBytes(config)
  const share = (memoryLimitBytes * CONNECTION_LIMITS.PRE_LOGIN_MEMORY_PERCENT) / 100
  return Math.max(CONNECTION_LIMITS.MIN_PRE_LOGIN_SOCKETS, Math.floor(share / perConnection))
}

/** The pre-login limit from config, with its default */
export function resolvePreLoginMaxBytes(config: { readonly ssh?: Partial<Config['ssh']> | undefined }): number {
  return config.ssh?.maxPreLoginMessageBytes ?? CONNECTION_LIMITS.MAX_PRE_LOGIN_MESSAGE_BYTES
}

function readObject(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null ? Reflect.get(source, key) : undefined
}

/** Set a numeric field only where it already is a number */
function setNumber(target: unknown, key: string, value: number): boolean {
  if (typeof target !== 'object' || target === null || typeof Reflect.get(target, key) !== 'number') {
    return false
  }
  return Reflect.set(target, key, value)
}

/**
 * A long-polling transport's body limits. Engine.IO 6.6.13 reads them from
 * the transport's own options object (`opts`, one per transport), earlier
 * versions from a `maxHttpBufferSize` field on the transport.
 */
function limitPolling(transport: unknown, bytes: number, pieces?: MessagePieceLimits): boolean {
  if (setNumber(transport, 'maxHttpBufferSize', bytes)) {
    return true
  }
  if (readObject(transport, 'name') !== 'polling') {
    return false
  }
  const opts = readObject(transport, 'opts')
  if (pieces !== undefined) {
    // Request body reads Engine.IO buffers before it answers 413
    setNumber(opts, 'maxBufferedChunks', pieces.chunks)
  }
  return setNumber(opts, 'maxHttpBufferSize', bytes)
}

/**
 * Limit what one transport accepts: a polling transport's body size, or the
 * `ws` receiver's payload limit under a WebSocket transport; with `pieces`,
 * also the pieces one message may arrive in.
 */
export function limitTransport(
  transport: unknown,
  bytes: number,
  pieces?: MessagePieceLimits
): boolean {
  if (limitPolling(transport, bytes, pieces)) {
    return true
  }
  const receiver = readObject(readObject(transport, 'socket'), '_receiver')
  if (pieces !== undefined) {
    // TCP reads and fragments one incomplete message may be held in
    // (ws `maxBufferedChunks` and `maxFragments`)
    setNumber(receiver, '_maxBufferedChunks', pieces.chunks)
    setNumber(receiver, '_maxFragments', pieces.fragments)
  }
  return setNumber(receiver, '_maxPayload', bytes)
}

/**
 * Count the TCP reads of every request body a long-polling transport takes
 * in (Engine.IO keeps one Buffer or string piece per read until the request
 * ends) and destroy the request past `limit()` reads. Wraps the transport
 * instance's `onDataRequest`, after which Engine.IO's own listener is set.
 */
export function countPollingBodyReads(transport: unknown, limit: () => number): boolean {
  const onDataRequest = readObject(transport, 'onDataRequest')
  if (typeof onDataRequest !== 'function' || readObject(transport, 'name') !== 'polling') {
    return false
  }
  return Reflect.set(transport as object, 'onDataRequest', (req: unknown, res: unknown) => {
    Reflect.apply(onDataRequest, transport, [req, res])
    const on = readObject(req, 'on')
    const tcp = readObject(req, 'socket')
    const destroy = readObject(tcp, 'destroy')
    if (typeof on !== 'function' || typeof destroy !== 'function') {
      return
    }
    let reads = 0
    Reflect.apply(on, req, ['data', () => {
      reads++
      if (reads === limit() + 1) {
        Reflect.apply(destroy, tcp, [])
      }
    }])
  })
}

interface ConnectionState {
  readonly connection: PreLoginConnection
  lifted: boolean
  /** Still counted among the connections that have not logged in */
  counted: boolean
  readonly fullBytes: number
  /** Closes the connection when it has gone quiet before logging in */
  idleTimer: ReturnType<typeof setTimeout> | null
  /** The latest upgrade probe Engine.IO took on for this connection */
  probe: unknown
}

/**
 * Close a connection and, on WebSocket, drop its TCP connection at once
 * rather than waiting for the peer to answer the close frame, so its place
 * in the connection limits is free for the connection replacing it.
 */
function terminateWebSocket(transport: unknown): void {
  const ws = readObject(transport, 'socket')
  const terminate = readObject(ws, 'terminate')
  if (typeof terminate === 'function') {
    Reflect.apply(terminate, ws, [])
  }
}

function closeAtOnce(state: ConnectionState): void {
  state.connection.close(true)
  terminateWebSocket(state.connection.transport)
  // An upgrade probe in progress holds what it buffered until its own close
  if (state.probe !== null) {
    terminateWebSocket(state.probe)
    state.probe = null
  }
}

/**
 * Note each upgrade probe of the connection as Engine.IO takes it on
 * (`_maybeUpgrade`, wrapped on the instance), so closing the connection to
 * make room can drop the probe's TCP connection too.
 */
function trackProbes(state: ConnectionState): void {
  const connection = state.connection
  const maybeUpgrade = readObject(connection, '_maybeUpgrade')
  if (typeof maybeUpgrade !== 'function') {
    return
  }
  Reflect.set(connection, '_maybeUpgrade', (transport: unknown) => {
    state.probe = transport
    Reflect.apply(maybeUpgrade, connection, [transport])
  })
}

/**
 * An upgrade WebSocket for a connection that is gone, or that is already
 * upgrading or upgraded, is refused by Engine.IO with a graceful close, and
 * `ws` keeps reading (and holding) what it is sent until the close
 * completes. Drop such a WebSocket's TCP connection at once instead, so a
 * client re-opening probes on a closed connection holds nothing. Wraps the
 * Engine.IO server instance's `onWebSocket`.
 */
function refuseDeadProbes(engine: unknown): void {
  const onWebSocket = readObject(engine, 'onWebSocket')
  if (typeof onWebSocket !== 'function') {
    return
  }
  Reflect.set(engine as object, 'onWebSocket', (req: unknown, socket: unknown, websocket: unknown) => {
    const sid = readObject(readObject(req, '_query'), 'sid')
    if (typeof sid === 'string') {
      const client = readObject(readObject(engine, 'clients'), sid)
      if (client === undefined || readObject(client, 'upgrading') === true || readObject(client, 'upgraded') === true) {
        const terminate = readObject(websocket, 'terminate')
        if (typeof terminate === 'function') {
          Reflect.apply(terminate, websocket, [])
          return
        }
      }
    }
    Reflect.apply(onWebSocket, engine, [req, socket, websocket])
  })
}

/** Engine.IO's ping interval when the server's cannot be read */
const DEFAULT_PING_INTERVAL_MS = 25_000

export class PreLoginLimit {
  private readonly states = new WeakMap<object, ConnectionState>()
  /** Connections that have not logged in, oldest first */
  private readonly waiting = new Set<ConnectionState>()
  private idleMs = DEFAULT_PING_INTERVAL_MS + CONNECTION_LIMITS.PRE_LOGIN_PING_TIMEOUT_MS

  /**
   * @param maxBytes largest message before login
   * @param fullBytes largest message after login (Socket.IO's 1 MB default)
   * @param capacity connections that have not logged in, at most
   */
  constructor(
    readonly maxBytes: number,
    readonly fullBytes: number = DEFAULT_MAX_HTTP_BUFFER_SIZE,
    readonly capacity: number = Number.POSITIVE_INFINITY
  ) {}

  /** Whether one more connection that has not logged in fits */
  hasRoom(): boolean {
    return this.waiting.size < this.capacity
  }

  /** Connections open now that have not logged in */
  openBeforeLogin(): number {
    return this.waiting.size
  }

  /**
   * Make room for a new connection by closing the oldest one that has not
   * logged in. A logged-in connection is never closed for this. Returns
   * false when there is none to close.
   */
  makeRoom(): boolean {
    const oldest = this.waiting.values().next()
    if (oldest.done === true) {
      return false
    }
    const state = oldest.value
    this.uncount(state)
    closeAtOnce(state)
    return true
  }

  /**
   * The Engine.IO server's own maxHttpBufferSize: the pre-login limit, so
   * every WebSocket and polling transport starts there, including a
   * WebSocket that is still an unconfirmed upgrade of a polling session.
   * A login raises it per connection.
   */
  serverMaxHttpBufferSize(): number {
    return Math.min(this.maxBytes, this.fullBytes)
  }

  /** Apply the limit to every connection the Engine.IO server opens */
  attach(engine: PreLoginEngine): void {
    refuseDeadProbes(engine)
    const pingInterval = readObject(readObject(engine, 'opts'), 'pingInterval')
    if (typeof pingInterval === 'number') {
      this.idleMs = pingInterval + CONNECTION_LIMITS.PRE_LOGIN_PING_TIMEOUT_MS
    }
    engine.on('connection', (connection) => {
      this.limit(connection, this.fullBytes)
    })
  }

  /** The socket logged in: the server's own limits apply from now on */
  lift(connection: unknown): void {
    if (typeof connection !== 'object' || connection === null) {
      return
    }
    const state = this.states.get(connection)
    if (state === undefined || state.lifted) {
      return
    }
    state.lifted = true
    this.uncount(state)
    limitTransport(readObject(connection, 'transport'), state.fullBytes, MESSAGE_PIECES)
  }

  /** Whether the connection is still held to the pre-login limit */
  isLimited(connection: object): boolean {
    const state = this.states.get(connection)
    return state !== undefined && !state.lifted && state.fullBytes > this.maxBytes
  }

  /** Whether the connection has not logged in (unknown connections count as not) */
  isBeforeLogin(connection: unknown): boolean {
    if (typeof connection !== 'object' || connection === null) {
      return true
    }
    return this.states.get(connection)?.lifted !== true
  }

  private uncount(state: ConnectionState): void {
    if (state.idleTimer !== null) {
      clearTimeout(state.idleTimer)
      state.idleTimer = null
    }
    if (state.counted) {
      state.counted = false
      this.waiting.delete(state)
    }
  }

  /** Close the connection when it sends nothing for a while before logging in */
  private watchIdle(state: ConnectionState): void {
    if (state.idleTimer !== null) {
      clearTimeout(state.idleTimer)
    }
    if (!state.counted) {
      state.idleTimer = null
      return
    }
    state.idleTimer = setTimeout(() => {
      state.idleTimer = null
      if (state.counted) {
        this.uncount(state)
        state.connection.close(true)
      }
    }, this.idleMs)
    state.idleTimer.unref()
  }

  private limit(connection: PreLoginConnection, fullBytes: number): void {
    const state: ConnectionState = { connection, lifted: false, counted: true, fullBytes, idleTimer: null, probe: null }
    this.states.set(connection, state)
    trackProbes(state)
    this.waiting.add(state)
    connection.on('close', () => {
      this.uncount(state)
    })
    connection.on('packet', (packet) => {
      this.watchIdle(state)
      if (!state.lifted && packetPayloadBytes(packet.data) > this.maxBytes) {
        connection.close(true)
      }
    })
    // A handshake that passed the check while another took the last place
    if (this.waiting.size > this.capacity) {
      this.uncount(state)
      connection.close(true)
      return
    }
    this.watchIdle(state)
    const limits = (lifted: boolean): [number, MessagePieceLimits] => lifted
      ? [fullBytes, MESSAGE_PIECES]
      : [this.maxBytes, PRE_LOGIN_MESSAGE_PIECES]
    limitTransport(connection.transport, ...limits(false))
    countPollingBodyReads(connection.transport, () => limits(state.lifted)[1].chunks)
    connection.on('upgrading', (transport) => {
      limitTransport(transport, ...limits(state.lifted))
    })
    connection.on('upgrade', (transport) => {
      limitTransport(transport, ...limits(state.lifted))
    })
  }
}
