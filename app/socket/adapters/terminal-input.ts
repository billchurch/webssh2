/**
 * Terminal input flow for one shell: writes input towards the SSH or telnet
 * peer and bounds what waits there.
 *
 * Input is written straight through while the peer keeps up. Once the shell
 * stream or the connection's TCP socket has a backlog, new input is merged
 * into one buffer and written as a single chunk when the backlog drains, so
 * a flood of tiny `data` events costs bytes, not one queued write each. The
 * queue counted against the cap is the merged input plus the stream's queue
 * plus the TCP socket's queue: an SSH server that opens a huge channel
 * window and stops reading leaves the channel empty and fills the socket.
 *
 * The decisions are in `../socket-budget.ts`.
 *
 * @module socket/adapters/terminal-input
 */

import type { Result } from '../../types/result.js'
import { ok, err } from '../../utils/result.js'
import {
  admitInput,
  admitInputChunk,
  canFlushInput,
  canWriteInputNow,
  totalQueuedInput,
  type InputQueue
} from '../socket-budget.js'
import type { BudgetHandle } from '../../services/resource-budget.js'
import { ByteAccumulator } from '../../utils/byte-accumulator.js'

export { ByteAccumulator } from '../../utils/byte-accumulator.js'

/** The part of a shell stream input flow uses */
export interface InputSink {
  write(chunk: Buffer): unknown
  readonly writableLength: number
}

export interface TerminalInputOptions {
  readonly sink: InputSink
  /** Bytes queued on the connection's TCP socket (0 when unknown) */
  readonly transportQueuedBytes: () => number
  /** Input that may wait for the peer: merged, stream and socket together */
  readonly maxQueuedBytes: number
  /** Largest single payload */
  readonly maxChunkBytes: number
  /** Below this socket backlog input is written straight through */
  readonly directWriteMark: number
  readonly flushIntervalMs: number
  /** Called whenever the queued total may have changed */
  readonly onQueueChange?: (queuedBytes: number) => void
  /** This shell's place in the process-wide input budget; released on destroy */
  readonly budget?: BudgetHandle
  readonly debug?: (...args: unknown[]) => void
}

export type InputRefusal =
  | { readonly kind: 'chunk_too_large'; readonly incomingBytes: number; readonly limit: number }
  | {
      readonly kind: 'queue_full'
      readonly queuedBytes: number
      readonly incomingBytes: number
      readonly limit: number
    }
  | {
      readonly kind: 'total_full'
      readonly totalBytes: number
      readonly incomingBytes: number
      readonly limit: number
    }

export interface TerminalInputController {
  /** Queue input for the peer, or refuse it when the queue is full */
  push(data: Buffer | string): Result<void, InputRefusal>
  /** Input waiting for the peer, wherever it waits */
  queuedBytes(): number
  /** Stop flushing; merged input is dropped */
  destroy(): void
}

const toBuffer = (data: Buffer | string): Buffer =>
  typeof data === 'string' ? Buffer.from(data, 'utf8') : data

/** Create the input flow for one shell stream */
export function createTerminalInput(options: TerminalInputOptions): TerminalInputController {
  return new TerminalInput(options)
}

class TerminalInput implements TerminalInputController {
  private readonly pending = new ByteAccumulator()
  private timer: ReturnType<typeof setTimeout> | null = null
  private destroyed = false

  constructor(private readonly options: TerminalInputOptions) {}

  push(data: Buffer | string): Result<void, InputRefusal> {
    const chunk = toBuffer(data)
    const admitted = this.admit(chunk.length)
    if (!admitted.ok) {
      return admitted
    }
    if (this.destroyed) {
      return ok(undefined)
    }
    if (canWriteInputNow(admitted.value, this.options.directWriteMark)) {
      this.write(chunk)
    } else {
      this.pending.append(chunk)
    }
    this.settle()
    return ok(undefined)
  }

  queuedBytes(): number {
    return totalQueuedInput(this.measure())
  }

  destroy(): void {
    this.destroyed = true
    this.options.budget?.release()
    this.pending.clear()
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Check one payload against the chunk limit, this socket's cap and the total */
  private admit(incoming: number): Result<InputQueue, InputRefusal> {
    const size = admitInputChunk(incoming, this.options.maxChunkBytes)
    if (!size.ok) {
      return err({ kind: 'chunk_too_large', ...size.error })
    }
    const queue = this.measure()
    this.report(queue)
    const admission = admitInput(totalQueuedInput(queue), incoming, this.options.maxQueuedBytes)
    if (!admission.ok) {
      return err({ kind: 'queue_full', ...admission.error })
    }
    const total = this.admitTotal(incoming)
    return total.ok ? ok(queue) : total
  }

  // Room in the process-wide budget; larger holders may be evicted for it
  private admitTotal(incoming: number): Result<void, InputRefusal> {
    const budget = this.options.budget
    if (budget === undefined) {
      return ok(undefined)
    }
    const admitted = budget.admit(incoming)
    if (admitted.ok) {
      return ok(undefined)
    }
    return err({
      kind: 'total_full',
      totalBytes: admitted.error.total,
      incomingBytes: incoming,
      limit: admitted.error.limit
    })
  }

  private measure(): InputQueue {
    return {
      pendingBytes: this.pending.length,
      streamBytes: readLength(this.options.sink),
      transportBytes: safeRead(this.options.transportQueuedBytes)
    }
  }

  private report(queue: InputQueue): void {
    const total = totalQueuedInput(queue)
    this.options.budget?.set(total)
    this.options.onQueueChange?.(total)
  }

  private write(chunk: Buffer): void {
    try {
      this.options.sink.write(chunk)
    } catch (error) {
      this.options.debug?.('Shell write failed:', error)
    }
  }

  /** Report the queue and keep checking while anything is queued */
  private settle(): void {
    const queue = this.measure()
    this.report(queue)
    if (totalQueuedInput(queue) > 0 && this.timer === null && !this.destroyed) {
      this.timer = setTimeout(this.tick, this.options.flushIntervalMs)
    }
  }

  // Flush merged input once the backlog has drained
  private readonly tick = (): void => {
    this.timer = null
    if (this.destroyed) {
      return
    }
    const queue = this.measure()
    if (queue.pendingBytes > 0 && canFlushInput(queue, this.options.directWriteMark)) {
      this.write(this.pending.take())
    }
    this.settle()
  }
}

function readLength(sink: InputSink): number {
  try {
    const length = sink.writableLength
    return Number.isFinite(length) ? length : 0
  } catch {
    return 0
  }
}

function safeRead(read: () => number): number {
  try {
    const value = read()
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

/**
 * Bytes a TCP socket (or anything with `writableLength`) has queued.
 * Returns 0 for anything else.
 */
export function readWritableLength(value: unknown): number {
  if (typeof value !== 'object' || value === null) {
    return 0
  }
  const length: unknown = Reflect.get(value, 'writableLength')
  return typeof length === 'number' && Number.isFinite(length) ? length : 0
}

/**
 * The TCP socket under an ssh2 Client. ssh2 keeps it as `_sock` and passes
 * channel data straight to it while the server's window allows, so its
 * queue is where input waits when a server stops reading.
 */
export function readSshTransportSocket(client: unknown): unknown {
  if (typeof client !== 'object' || client === null) {
    return null
  }
  return Reflect.get(client, '_sock') ?? null
}

/**
 * Bytes an ssh2 Client holds for its server below the channel: the TCP
 * socket's queue, plus the packets ssh2 keeps back while a key exchange
 * runs (a server can start one and never finish it, and channel writes
 * still complete at once while its window allows).
 */
export function readSshTransportQueue(client: unknown): number {
  const socketBytes = readWritableLength(readSshTransportSocket(client))
  if (typeof client !== 'object' || client === null) {
    return socketBytes
  }
  const protocol: unknown = Reflect.get(client, '_protocol')
  if (typeof protocol !== 'object' || protocol === null) {
    return socketBytes
  }
  const queue: unknown = Reflect.get(protocol, '_queue')
  if (!Array.isArray(queue)) {
    return socketBytes
  }
  let queued = 0
  for (const packet of queue as unknown[]) {
    if (Buffer.isBuffer(packet)) {
      queued += packet.length
    }
  }
  return socketBytes + queued
}
