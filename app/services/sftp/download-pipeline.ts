/**
 * SFTP Download Pipeline
 *
 * Reads a remote file with parallel SFTP reads and hands chunks to the
 * caller in order, with a bounded read-ahead: a new read starts only while
 * reads in flight plus chunks waiting to be sent fit in the window. When the
 * caller's onChunk waits (socket backpressure), reading stops too. The
 * pipeline stops as soon as its transfer is no longer active (cancelled,
 * failed or cleared), and run() resolves only once no read is in flight and
 * the file handle is closed.
 *
 * @module services/sftp/download-pipeline
 */

import type { SFTPWrapper } from 'ssh2'
import type { TransferId } from '../../types/branded.js'
import type { DownloadChunkData } from './sftp-service.js'

/** The SFTP calls the pipeline needs */
export type DownloadSftp = Pick<SFTPWrapper, 'open' | 'read' | 'close'>

/** Read-ahead state the next-read decision depends on */
export interface ReadAheadState {
  readonly nextChunkToRead: number
  readonly totalChunks: number
  readonly inFlight: number
  readonly buffered: number
}

/**
 * Number of chunks a download may hold at once (reads in flight plus chunks
 * waiting to be sent): at most `maxConcurrency`, at most `readAheadBytes`
 * worth of chunks, and at least 1.
 */
export function computeReadWindow(
  chunkSize: number,
  maxConcurrency: number,
  readAheadBytes: number
): number {
  const byBytes = Math.floor(readAheadBytes / Math.max(1, chunkSize))
  return Math.max(1, Math.min(maxConcurrency, byBytes))
}

/** How many new reads to start now without exceeding the window */
export function readsToStart(state: ReadAheadState, window: number): number {
  const room = window - state.inFlight - state.buffered
  const remaining = state.totalChunks - state.nextChunkToRead
  return Math.max(0, Math.min(room, remaining))
}

/** Failure reported by the pipeline */
export interface DownloadPipelineFailure {
  readonly kind: 'open' | 'read' | 'send' | 'busy'
  readonly message: string
}

/**
 * The process-wide budget read-ahead counts against: a read starts only
 * when its buffer fits, and a sent chunk gives its bytes back. The caller
 * releases whatever is still held once run() has resolved.
 */
export interface ReadAheadBudget {
  grow(bytes: number): boolean
  shrink(bytes: number): void
}

const BUSY_MESSAGE = 'Server busy: download read-ahead limit reached'

export interface DownloadPipelineOptions {
  readonly sftp: DownloadSftp
  readonly transferId: TransferId
  readonly remotePath: string
  readonly fileSize: number
  readonly chunkSize: number
  readonly window: number
  /** False once the transfer is cancelled, failed or cleared */
  readonly isActive: () => boolean
  /** Send one chunk; the pipeline waits for it before sending the next */
  readonly onChunk: (chunk: DownloadChunkData) => void | Promise<void>
  /** Every chunk has been sent */
  readonly onComplete: () => void
  readonly onFailure: (failure: DownloadPipelineFailure) => void
  /** Process-wide read-ahead budget; unbounded when left out */
  readonly budget?: ReadAheadBudget
}

export class DownloadPipeline {
  private readonly totalChunks: number
  private readonly buffered = new Map<number, Buffer>()
  private nextChunkToRead = 0
  private nextChunkToEmit = 0
  private inFlight = 0
  private emitting = false
  private stopped = false
  private handle: Buffer | null = null
  private resolveRun: (() => void) | null = null

  constructor(private readonly options: DownloadPipelineOptions) {
    this.totalChunks = Math.ceil(options.fileSize / options.chunkSize)
  }

  /** Open the file and stream it; resolves once the pipeline has fully stopped */
  run(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.resolveRun = resolve
      this.options.sftp.open(this.options.remotePath, 'r', (error, handle) => {
        this.onOpened(error, handle)
      })
    })
  }

  /** Stop reading and sending; buffered chunks are dropped */
  stop(): void {
    this.stopped = true
    this.buffered.clear()
    this.finishIfIdle()
  }

  private onOpened(error: Error | null | undefined, handle: Buffer): void {
    if (error !== null && error !== undefined) {
      this.stopped = true
      this.options.onFailure({ kind: 'open', message: error.message })
      this.finishIfIdle()
      return
    }
    this.handle = handle
    if (this.stopped || !this.options.isActive()) {
      this.stop()
      return
    }
    if (this.totalChunks === 0) {
      this.track(this.sendEmptyFile())
      return
    }
    this.startReads()
  }

  // A zero-length file still gets one (empty) last chunk, so the client
  // completes it like any other download
  private async sendEmptyFile(): Promise<void> {
    this.emitting = true
    await this.options.onChunk({
      transferId: this.options.transferId,
      chunkIndex: 0,
      data: Buffer.alloc(0),
      isLast: true
    })
    this.emitting = false
    this.completeIfActive()
  }

  private startReads(): void {
    if (this.stopped) {
      return
    }
    const count = readsToStart(
      {
        nextChunkToRead: this.nextChunkToRead,
        totalChunks: this.totalChunks,
        inFlight: this.inFlight,
        buffered: this.buffered.size
      },
      this.options.window
    )
    for (let i = 0; i < count; i++) {
      if (!this.reserveRead(this.nextChunkToRead)) {
        this.failIfStarved()
        return
      }
      this.readChunk(this.nextChunkToRead)
      this.nextChunkToRead++
    }
  }

  private chunkLength(chunkIndex: number): number {
    const offset = chunkIndex * this.options.chunkSize
    return Math.min(this.options.chunkSize, this.options.fileSize - offset)
  }

  private reserveRead(chunkIndex: number): boolean {
    const budget = this.options.budget
    return budget === undefined || budget.grow(this.chunkLength(chunkIndex))
  }

  // Nothing in flight and no room for one read: the download cannot move
  private failIfStarved(): void {
    if (this.inFlight > 0 || this.buffered.size > 0 || this.emitting) {
      return
    }
    this.stop()
    this.options.onFailure({ kind: 'busy', message: BUSY_MESSAGE })
  }

  private readChunk(chunkIndex: number): void {
    const handle = this.handle
    if (handle === null) {
      return
    }
    const offset = chunkIndex * this.options.chunkSize
    const length = this.chunkLength(chunkIndex)
    const target = Buffer.alloc(length)
    this.inFlight++
    this.options.sftp.read(handle, target, 0, length, offset, (error, bytesRead) => {
      this.inFlight--
      this.onRead(chunkIndex, error, target, bytesRead)
    })
  }

  private onRead(
    chunkIndex: number,
    error: Error | null | undefined,
    target: Buffer,
    bytesRead: number
  ): void {
    if (this.stopped) {
      this.finishIfIdle()
      return
    }
    if (error !== null && error !== undefined) {
      this.stop()
      this.options.onFailure({ kind: 'read', message: error.message })
      return
    }
    if (!this.options.isActive()) {
      this.stop()
      return
    }
    this.buffered.set(chunkIndex, target.subarray(0, bytesRead))
    this.track(this.emitBuffered())
  }

  private async emitBuffered(): Promise<void> {
    if (this.emitting) {
      return
    }
    this.emitting = true
    let chunk = this.takeNextChunk()
    while (chunk !== undefined) {
      const isLast = this.nextChunkToEmit === this.totalChunks - 1
      await this.options.onChunk({
        transferId: this.options.transferId,
        chunkIndex: this.nextChunkToEmit,
        data: chunk,
        isLast
      })
      this.options.budget?.shrink(this.chunkLength(this.nextChunkToEmit))
      this.nextChunkToEmit++
      if (isLast) {
        this.emitting = false
        this.completeIfActive()
        return
      }
      this.startReads()
      chunk = this.takeNextChunk()
    }
    this.emitting = false
    this.finishIfIdle()
  }

  // The next in-order chunk, or undefined when it hasn't arrived or the
  // transfer is no longer active (which stops the pipeline)
  private takeNextChunk(): Buffer | undefined {
    if (this.stopped) {
      return undefined
    }
    if (!this.options.isActive()) {
      this.stop()
      return undefined
    }
    const chunk = this.buffered.get(this.nextChunkToEmit)
    this.buffered.delete(this.nextChunkToEmit)
    return chunk
  }

  // A failing onChunk stops the download instead of leaving a rejected promise
  private track(sending: Promise<void>): void {
    sending.catch((error: unknown) => {
      this.emitting = false
      this.stop()
      this.options.onFailure({
        kind: 'send',
        message: error instanceof Error ? error.message : 'Download failed'
      })
    })
  }

  private completeIfActive(): void {
    const active = this.options.isActive()
    this.stopped = true
    if (active) {
      this.options.onComplete()
    }
    this.finishIfIdle()
  }

  // Close the handle and resolve run() once nothing is in flight
  private finishIfIdle(): void {
    if (!this.stopped || this.inFlight > 0 || this.emitting) {
      return
    }
    const handle = this.handle
    this.handle = null
    if (handle !== null) {
      this.options.sftp.close(handle, () => { /* closing errors are not actionable */ })
    }
    const resolve = this.resolveRun
    this.resolveRun = null
    resolve?.()
  }
}
