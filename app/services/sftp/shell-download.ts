/**
 * Shell-backend download stream
 *
 * Turns the output of `cat` on an exec channel into ordered chunks. The
 * channel is paused while chunks are being sent, so the remote side can't
 * push data faster than the client takes it (the SSH window closes), and at
 * most one chunk plus one channel packet is held in memory. The stream stops
 * when its transfer is no longer active or the data passes `maxBytes`.
 *
 * @module services/sftp/shell-download
 */

import type { TransferId } from '../../types/branded.js'
import type { DownloadChunkData } from './sftp-service.js'
import { fitsWithin, splitChunks } from './shell-output.js'

/** The parts of an ssh2 exec channel the download uses */
export interface ShellDownloadChannel {
  on(event: 'data', listener: (data: Buffer) => void): unknown
  on(event: 'end' | 'close', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  pause(): unknown
  resume(): unknown
  destroy(): unknown
}

export interface ShellDownloadFailure {
  readonly kind: 'stream' | 'too-large'
  readonly message: string
}

export interface ShellDownloadOptions {
  readonly channel: ShellDownloadChannel
  readonly transferId: TransferId
  readonly chunkSize: number
  /** Most data accepted; more fails the download */
  readonly maxBytes: number
  readonly isActive: () => boolean
  readonly onChunk: (chunk: DownloadChunkData) => void | Promise<void>
  readonly onComplete: () => void
  readonly onFailure: (failure: ShellDownloadFailure) => void
}

export class ShellDownload {
  private pending: Buffer = Buffer.alloc(0)
  private received = 0
  private chunkIndex = 0
  private queue: Promise<void> = Promise.resolve()
  private stopped = false
  private resolveRun: (() => void) | null = null

  constructor(private readonly options: ShellDownloadOptions) {}

  /** Stream the channel; resolves once the download has finished or stopped */
  run(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.resolveRun = resolve
      const { channel } = this.options
      channel.on('data', (data: Buffer) => {
        this.onData(data)
      })
      channel.on('end', () => {
        this.enqueue(() => this.sendLast())
      })
      channel.on('close', () => {
        // Queued after any final chunk, so a normal end completes first; a
        // channel that closes without ending cut the file short
        this.enqueue(() => {
          this.fail({ kind: 'stream', message: 'Download ended early' })
          return Promise.resolve()
        })
      })
      channel.on('error', (error: Error) => {
        this.fail({ kind: 'stream', message: error.message })
      })
    })
  }

  /** Stop the download and close the channel */
  stop(): void {
    const resolve = this.resolveRun
    this.resolveRun = null
    if (!this.stopped) {
      this.stopped = true
      this.pending = Buffer.alloc(0)
      try {
        this.options.channel.destroy()
      } catch {
        // The channel is already gone
      }
    }
    resolve?.()
  }

  private onData(data: Buffer): void {
    if (this.stopped) {
      return
    }
    if (!this.options.isActive()) {
      this.stop()
      return
    }
    if (!fitsWithin(this.received, data.length, this.options.maxBytes)) {
      this.fail({ kind: 'too-large', message: `File exceeds maximum ${this.options.maxBytes}` })
      return
    }
    this.received += data.length
    const { chunks, rest } = splitChunks(Buffer.concat([this.pending, data]), this.options.chunkSize)
    this.pending = rest
    if (chunks.length === 0) {
      return
    }
    this.options.channel.pause()
    this.enqueue(async () => {
      for (const chunk of chunks) {
        await this.send(chunk, false)
      }
      if (!this.stopped) {
        this.options.channel.resume()
      }
    })
  }

  private async sendLast(): Promise<void> {
    // A file that is an exact multiple of the chunk size ends with an empty chunk
    await this.send(this.pending, true)
    if (this.stopped) {
      return
    }
    this.pending = Buffer.alloc(0)
    this.options.onComplete()
    this.stop()
  }

  private async send(data: Buffer, isLast: boolean): Promise<void> {
    if (this.stopped) {
      return
    }
    if (!this.options.isActive()) {
      this.stop()
      return
    }
    const chunkIndex = this.chunkIndex
    this.chunkIndex++
    await this.options.onChunk({ transferId: this.options.transferId, chunkIndex, data, isLast })
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error: unknown) => {
      this.fail({ kind: 'stream', message: error instanceof Error ? error.message : 'Download failed' })
    })
  }

  private fail(failure: ShellDownloadFailure): void {
    if (this.stopped) {
      return
    }
    this.stop()
    this.options.onFailure(failure)
  }
}
