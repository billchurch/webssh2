/**
 * Bounds on what an SSH shell channel can buffer in the gateway.
 *
 * ssh2 grants the server a fixed 2 MiB channel window and gives the channel
 * a 2 MiB read buffer. While the gateway holds the stream paused (the
 * browser is not taking output), ssh2 keeps pushing what arrives and keeps
 * re-opening the window until that buffer is full, so a paused channel
 * could hold its buffer plus another window: about 4 MiB per session.
 *
 * - The read buffer's high-water mark is lowered, so ssh2 stops re-opening
 *   the window as soon as a little is buffered: a paused channel then holds
 *   at most what is left of the window plus that little.
 * - ssh2 drops data for a full window only when the window is exactly 0; a
 *   server that sends past it drives the window below 0 and is then never
 *   stopped. The gateway checks after every read from the connection's TCP
 *   socket and closes a connection whose server sent past the window or
 *   whose channel holds more than a window allows.
 *
 * - Every SSH packet becomes its own Buffer in ssh2, and a Buffer costs
 *   hundreds of bytes besides its data: a window sent as one-byte packets
 *   is about two million objects. Small chunks are merged into blocks of up
 *   to `COALESCE_BYTES` as ssh2 hands them over (`coalesceChannelInput`),
 *   so what a channel holds costs about its bytes.
 *
 * ssh2 keeps these in private fields (`_readableState`, `incoming.window`,
 * `_sock`); each is read with a type check and left alone when absent.
 *
 * @module services/ssh/channel-flow
 */

import { SSH_CHANNEL_LIMITS } from '../../constants/core.js'

function objectField(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null ? Reflect.get(source, key) : undefined
}

function numberField(source: unknown, key: string): number | null {
  const value = objectField(source, key)
  return typeof value === 'number' ? value : null
}

/** Set a readable stream's buffer high-water mark; false when it has none */
function setReadHighWater(stream: unknown, bytes: number): boolean {
  const state = objectField(stream, '_readableState')
  if (numberField(state, 'highWaterMark') === null) {
    return false
  }
  return Reflect.set(state as object, 'highWaterMark', bytes)
}

/**
 * Lower the read buffer of a shell channel and of its stderr stream to
 * `bytes`. Returns whether the channel's own buffer was set.
 */
export function limitChannelReadBuffer(
  channel: unknown,
  bytes: number = SSH_CHANNEL_LIMITS.READ_HIGH_WATER_BYTES
): boolean {
  setReadHighWater(objectField(channel, 'stderr'), bytes)
  return setReadHighWater(channel, bytes)
}

/** Bytes a channel holds unread, stdout and stderr together */
export function channelBufferedBytes(channel: unknown): number {
  const out = numberField(channel, 'readableLength') ?? 0
  const err = numberField(objectField(channel, 'stderr'), 'readableLength') ?? 0
  return out + err
}

/** Most a channel can hold when its server keeps to the window. Pure function. */
export function channelBufferCap(readHighWater: number = SSH_CHANNEL_LIMITS.READ_HIGH_WATER_BYTES): number {
  return SSH_CHANNEL_LIMITS.WINDOW_BYTES + readHighWater + SSH_CHANNEL_LIMITS.MAX_PACKET_BYTES
}

export type ChannelOverrun = 'window' | 'buffer'

/**
 * Whether the server broke flow control: sent past the window ssh2 granted,
 * or left the channel holding more than the window allows. Null when not.
 */
export function detectChannelOverrun(channel: unknown, cap: number = channelBufferCap()): ChannelOverrun | null {
  const window = numberField(objectField(channel, 'incoming'), 'window')
  if (window !== null && window < 0) {
    return 'window'
  }
  return channelBufferedBytes(channel) > cap ? 'buffer' : null
}

/** What the guard needs from the TCP socket under an ssh2 Client */
interface DataSource {
  on(event: 'data', listener: () => void): unknown
  removeListener(event: 'data', listener: () => void): unknown
}

function isDataSource(value: unknown): value is DataSource {
  return (
    typeof objectField(value, 'on') === 'function' &&
    typeof objectField(value, 'removeListener') === 'function'
  )
}

/**
 * Check the channel after each read from the connection's TCP socket (ssh2
 * has handled the data by then) and call `onOverrun` once when the server
 * broke flow control. Returns the function that stops checking; it also
 * stops when the channel closes.
 */
export function guardChannelFlow(
  client: unknown,
  channel: unknown,
  onOverrun: (overrun: ChannelOverrun) => void
): () => void {
  const socket = objectField(client, '_sock')
  if (!isDataSource(socket)) {
    return () => undefined
  }
  let stopped = false
  const stop = (): void => {
    if (!stopped) {
      stopped = true
      socket.removeListener('data', check)
    }
  }
  function check(): void {
    const overrun = detectChannelOverrun(channel)
    if (overrun !== null) {
      stop()
      onOverrun(overrun)
    }
  }
  socket.on('data', check)
  const once = objectField(channel, 'once')
  if (typeof once === 'function') {
    Reflect.apply(once, channel, ['close', stop])
  }
  return stop
}

type PushFn = (chunk: unknown, encoding?: unknown) => boolean

/** The readable side's buffer and flow state, read through its public getters */
interface ReadableView {
  readonly readableLength: number
  readonly readableHighWaterMark: number
  readonly readableFlowing: boolean | null
  on(event: 'resume', listener: () => void): unknown
}

function isReadableView(value: unknown): value is ReadableView {
  return (
    numberField(value, 'readableLength') !== null &&
    numberField(value, 'readableHighWaterMark') !== null &&
    typeof objectField(value, 'on') === 'function'
  )
}

/**
 * Merge what ssh2 pushes into one readable stream: chunks smaller than
 * `blockBytes` are copied into one block, which is handed on when full,
 * when the stream flows (on the next turn of the event loop) or when it
 * resumes. While the stream is paused nothing small is handed on, so its
 * buffer holds blocks, not one object per packet. Order is kept, and the
 * end of the stream (`push(null)`) hands on what is pending first.
 */
function coalesceReadable(stream: unknown, blockBytes: number): boolean {
  const push = objectField(stream, 'push')
  if (typeof push !== 'function' || !isReadableView(stream)) {
    return false
  }
  const original: PushFn = (chunk, encoding) => Reflect.apply(push, stream, [chunk, encoding]) as boolean
  let block: Buffer | null = null
  let used = 0
  let scheduled = false

  const handOn = (): void => {
    if (block === null || used === 0) {
      return
    }
    const out = Buffer.from(block.subarray(0, used))
    used = 0
    original(out)
  }
  const flushIfFlowing = (): void => {
    scheduled = false
    if (stream.readableFlowing === true) {
      handOn()
    }
  }
  const schedule = (): void => {
    if (!scheduled && stream.readableFlowing === true) {
      scheduled = true
      setImmediate(flushIfFlowing)
    }
  }
  stream.on('resume', () => {
    handOn()
  })

  const coalescing: PushFn = (chunk, encoding) => {
    if (!Buffer.isBuffer(chunk)) {
      handOn()
      return original(chunk, encoding)
    }
    if (used + chunk.length > blockBytes) {
      handOn()
    }
    if (chunk.length >= blockBytes) {
      return original(chunk)
    }
    block ??= Buffer.allocUnsafe(blockBytes)
    chunk.copy(block, used)
    used += chunk.length
    if (used === blockBytes) {
      handOn()
    }
    schedule()
    return stream.readableLength + used < stream.readableHighWaterMark
  }
  return Reflect.set(stream, 'push', coalescing)
}

/**
 * Merge small chunks of a channel (and of its stderr) into blocks of up to
 * `blockBytes`. Returns whether the channel itself was set up.
 */
export function coalesceChannelInput(
  channel: unknown,
  blockBytes: number = SSH_CHANNEL_LIMITS.COALESCE_BYTES
): boolean {
  coalesceReadable(objectField(channel, 'stderr'), blockBytes)
  return coalesceReadable(channel, blockBytes)
}
