/**
 * Per-socket resource budget: the limits one Socket.IO connection may use,
 * and the pure decisions that enforce them. The adapters in
 * `app/socket/adapters/` read the measurements and act on the decisions.
 *
 * - Output: the terminal stream pauses while the socket has more than the
 *   high-water mark queued for the browser, on every transport.
 * - Input: terminal input queued towards a peer that is not reading is capped,
 *   counting the shell stream, the connection's TCP socket and input merged
 *   while those drain.
 * - Exec: one socket runs a bounded number of exec requests at once.
 * - Login: one login runs at a time; a new one replaces the old connection.
 *
 * @module socket/socket-budget
 */

import type { Config } from '../types/config.js'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import { STREAM_LIMITS } from '../constants/core.js'

const LOW_WATER_MARK_DIVISOR = 4

export interface SocketBudgetLimits {
  /** Queued output (bytes) at which the terminal stream pauses */
  readonly outputHighWaterMark: number
  /** Queued output (bytes) below which a paused stream resumes */
  readonly outputLowWaterMark: number
  /** Terminal input (bytes) that may wait for the peer to read it */
  readonly maxQueuedInputBytes: number
  /** Exec requests one socket may have running at once */
  readonly maxConcurrentExecs: number
  /** Least time between two resizes applied to the peer */
  readonly resizeMinIntervalMs: number
  /** Largest single terminal input payload */
  readonly maxInputChunkBytes: number
  /** TCP backlog below which input is written straight through */
  readonly inputDirectWriteMark: number
  /** How often merged input is checked for a drained queue */
  readonly inputFlushIntervalMs: number
}

/** Read the socket limits from config, falling back to the defaults */
export function resolveSocketBudgetLimits(config: Pick<Config, 'ssh'>): SocketBudgetLimits {
  const ssh = config.ssh as Partial<Config['ssh']> | undefined
  const outputHighWaterMark = ssh?.socketHighWaterMark ?? STREAM_LIMITS.SOCKET_HIGH_WATER_MARK
  return {
    outputHighWaterMark,
    outputLowWaterMark: Math.floor(outputHighWaterMark / LOW_WATER_MARK_DIVISOR),
    maxQueuedInputBytes: ssh?.maxQueuedInputBytes ?? STREAM_LIMITS.MAX_QUEUED_INPUT_BYTES,
    maxConcurrentExecs: ssh?.maxConcurrentExecs ?? STREAM_LIMITS.MAX_CONCURRENT_EXECS,
    resizeMinIntervalMs: STREAM_LIMITS.RESIZE_MIN_INTERVAL_MS,
    maxInputChunkBytes: STREAM_LIMITS.MAX_INPUT_CHUNK_BYTES,
    inputDirectWriteMark: STREAM_LIMITS.INPUT_DIRECT_WRITE_MARK,
    inputFlushIntervalMs: STREAM_LIMITS.INPUT_FLUSH_INTERVAL_MS
  }
}

// ── Output ────────────────────────────────────────────────────────────

function packetDataBytes(data: unknown): number {
  if (typeof data === 'string') {
    return data.length
  }
  if (data instanceof ArrayBuffer) {
    return data.byteLength
  }
  if (ArrayBuffer.isView(data)) {
    return data.byteLength
  }
  return 0
}

/**
 * What a queued Engine.IO packet costs besides its data (the packet object
 * and its encoding), so a queue of tiny packets counts by what it holds
 */
export const QUEUED_PACKET_OVERHEAD_BYTES = 128

/** Bytes in Engine.IO packets not yet handed to the transport, or null */
function sumWriteBufferBytes(writeBuffer: unknown): number | null {
  if (!Array.isArray(writeBuffer)) {
    return null
  }
  let total = 0
  for (const packet of writeBuffer as unknown[]) {
    if (typeof packet === 'object' && packet !== null) {
      total += packetDataBytes((packet as Record<string, unknown>)['data']) + QUEUED_PACKET_OVERHEAD_BYTES
    }
  }
  return total
}

/** Bytes the WebSocket has accepted but not yet written, or null */
function readWebSocketBufferedAmount(transport: unknown): number | null {
  if (typeof transport !== 'object' || transport === null) {
    return null
  }
  const record = transport as Record<string, unknown>
  if (record['name'] !== 'websocket') {
    return null
  }
  const ws: unknown = record['socket']
  if (typeof ws !== 'object' || ws === null) {
    return null
  }
  const amount: unknown = (ws as Record<string, unknown>)['bufferedAmount']
  return typeof amount === 'number' ? amount : null
}

/**
 * Bytes queued for the browser on a Socket.IO connection (`socket.conn`),
 * on any transport: packets waiting in Engine.IO's write buffer (all a
 * long-polling client has not fetched yet) plus the WebSocket's own buffer.
 * Returns null when neither can be read.
 */
export function measureQueuedOutputBytes(conn: unknown): number | null {
  try {
    if (typeof conn !== 'object' || conn === null) {
      return null
    }
    const record = conn as Record<string, unknown>
    const pending = sumWriteBufferBytes(record['writeBuffer'])
    const wire = readWebSocketBufferedAmount(record['transport'])
    if (pending === null && wire === null) {
      return null
    }
    return (pending ?? 0) + (wire ?? 0)
  } catch {
    return null
  }
}

/** What a connection has queued for its client, read in constant time */
export interface OutputBacklog {
  /** Engine.IO packets not yet handed to the transport */
  readonly packets: number
  /** Bytes the WebSocket has accepted but not yet written */
  readonly unreadBytes: number
}

/** Read the backlog without walking the queue */
export function readOutputBacklog(conn: unknown): OutputBacklog {
  if (typeof conn !== 'object' || conn === null) {
    return { packets: 0, unreadBytes: 0 }
  }
  const writeBuffer: unknown = Reflect.get(conn, 'writeBuffer')
  return {
    packets: Array.isArray(writeBuffer) ? writeBuffer.length : 0,
    unreadBytes: readWebSocketBufferedAmount(Reflect.get(conn, 'transport')) ?? 0
  }
}

/**
 * True when a client has left so much unfetched that it should not be
 * served more: each request it sends can queue another reply
 */
export function isOutputBacklogged(
  backlog: OutputBacklog,
  limits: { readonly maxPackets: number; readonly maxUnreadBytes: number }
): boolean {
  return backlog.packets > limits.maxPackets || backlog.unreadBytes > limits.maxUnreadBytes
}

export type OutputFlowAction = 'pause' | 'resume' | 'none'

/**
 * Whether the terminal stream should pause or resume. Output that cannot be
 * measured counts as full: the stream pauses and stays paused until a
 * measurement shows the queue below the low-water mark.
 */
export function decideOutputFlow(
  queuedBytes: number | null,
  limits: Pick<SocketBudgetLimits, 'outputHighWaterMark' | 'outputLowWaterMark'>,
  paused: boolean
): OutputFlowAction {
  if (queuedBytes === null) {
    return paused ? 'none' : 'pause'
  }
  if (!paused && queuedBytes >= limits.outputHighWaterMark) {
    return 'pause'
  }
  if (paused && queuedBytes < limits.outputLowWaterMark) {
    return 'resume'
  }
  return 'none'
}

/** True when queued output is low enough for more to be sent */
export function isOutputDrained(
  queuedBytes: number | null,
  limits: Pick<SocketBudgetLimits, 'outputLowWaterMark'>
): boolean {
  return queuedBytes !== null && queuedBytes < limits.outputLowWaterMark
}

// ── Input ─────────────────────────────────────────────────────────────

export interface InputOverflow {
  readonly queuedBytes: number
  readonly incomingBytes: number
  readonly limit: number
}

/**
 * Admit a chunk of terminal input when what is already queued towards the
 * peer plus the chunk stays within the limit.
 */
export function admitInput(
  queuedBytes: number,
  incomingBytes: number,
  limit: number
): Result<void, InputOverflow> {
  if (queuedBytes + incomingBytes > limit) {
    return err({ queuedBytes, incomingBytes, limit })
  }
  return ok(undefined)
}

/** Bytes of terminal input waiting for the peer, wherever they wait */
export interface InputQueue {
  /** Merged input the gateway holds until the peer catches up */
  readonly pendingBytes: number
  /** Input the shell stream (SSH channel or telnet stream) has queued */
  readonly streamBytes: number
  /** Bytes the connection's TCP socket has not yet handed to the kernel */
  readonly transportBytes: number
}

export function totalQueuedInput(queue: InputQueue): number {
  return queue.pendingBytes + queue.streamBytes + queue.transportBytes
}

/**
 * Write input straight through only while nothing is merged, the stream
 * has nothing queued and the TCP socket has less than `directWriteMark`
 * queued. Otherwise input is merged into one buffer, so a stream of tiny
 * `data` events cannot queue one write (with its buffer and callback) each.
 */
export function canWriteInputNow(queue: InputQueue, directWriteMark: number): boolean {
  return queue.pendingBytes === 0 && canFlushInput(queue, directWriteMark)
}

/** Merged input may be written once the stream and socket have drained */
export function canFlushInput(
  queue: Pick<InputQueue, 'streamBytes' | 'transportBytes'>,
  directWriteMark: number
): boolean {
  return queue.streamBytes === 0 && queue.transportBytes < directWriteMark
}

export interface InputChunkTooLarge {
  readonly incomingBytes: number
  readonly limit: number
}

/** One `data` payload may be at most `limit` bytes */
export function admitInputChunk(
  incomingBytes: number,
  limit: number
): Result<void, InputChunkTooLarge> {
  return incomingBytes > limit ? err({ incomingBytes, limit }) : ok(undefined)
}

// ── Exec ──────────────────────────────────────────────────────────────

export interface ExecLimitReached {
  readonly active: number
  readonly limit: number
}

/** Take an exec slot; the value is the new number of running execs */
export function admitExec(active: number, limit: number): Result<number, ExecLimitReached> {
  if (active >= limit) {
    return err({ active, limit })
  }
  return ok(active + 1)
}

// ── Login ─────────────────────────────────────────────────────────────

/** `fresh`: the socket has no connection; `replace`: close the current one first */
export type LoginAdmission = 'fresh' | 'replace'

export interface LoginInFlight {
  readonly reason: 'login_in_flight'
}

/**
 * One login at a time per socket. A login on a socket that already has a
 * connection replaces it (the client's re-authenticate flow logs in again
 * on the same socket), so a socket never holds more than one connection.
 */
export function admitLogin(state: {
  readonly loginInFlight: boolean
  readonly hasConnection: boolean
}): Result<LoginAdmission, LoginInFlight> {
  if (state.loginInFlight) {
    return err({ reason: 'login_in_flight' })
  }
  return ok(state.hasConnection ? 'replace' : 'fresh')
}

// ── Resize ────────────────────────────────────────────────────────────

export type ResizeDecision =
  | { readonly kind: 'apply' }
  | { readonly kind: 'defer'; readonly delayMs: number }

/**
 * Apply a resize now, or defer it so the peer sees at most one resize per
 * interval (the latest size always arrives, after at most one interval).
 */
export function decideResize(
  now: number,
  lastAppliedAt: number | null,
  minIntervalMs: number
): ResizeDecision {
  if (lastAppliedAt === null) {
    return { kind: 'apply' }
  }
  const elapsed = now - lastAppliedAt
  if (elapsed >= minIntervalMs || elapsed < 0) {
    return { kind: 'apply' }
  }
  return { kind: 'defer', delayMs: minIntervalMs - elapsed }
}
