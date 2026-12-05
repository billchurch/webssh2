/**
 * Download limits: bounded read-ahead, cancellation, the concurrent-transfer
 * limit, and bounded output on the shell backend.
 *
 * @module tests/unit/services/sftp/download-limits
 */

import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Client as SSH2Client, SFTPWrapper } from 'ssh2'
import {
  DownloadPipeline,
  computeReadWindow,
  readsToStart,
  type DownloadSftp
} from '../../../../app/services/sftp/download-pipeline.js'
import { ShellDownload } from '../../../../app/services/sftp/shell-download.js'
import { BoundedOutput, splitChunks } from '../../../../app/services/sftp/shell-output.js'
import { SftpService, type DownloadChunkData } from '../../../../app/services/sftp/sftp-service.js'
import { ShellFileService } from '../../../../app/services/sftp/shell-file-service.js'
import { DEFAULT_SFTP_CONFIG } from '../../../../app/config/default-config.js'
import { SFTP_LIMITS } from '../../../../app/constants/sftp.js'
import type { SftpConfig } from '../../../../app/types/config.js'
import {
  createConnectionId,
  createSessionId,
  createTransferId
} from '../../../../app/types/branded.js'
import { TEST_USERNAME } from '../../../test-constants.js'

const HOME = `/home/${TEST_USERNAME}`
const CHUNK = 1024
const connectionId = createConnectionId('conn-limits')
const sessionId = createSessionId('session-limits')

type ReadCallback = (error: Error | undefined, bytesRead: number, data: Buffer) => void

/** An SFTP stand-in whose reads are answered only when the test says so */
interface HeldSftp {
  readonly sftp: DownloadSftp & Pick<SFTPWrapper, 'realpath' | 'stat'>
  readonly pending: ReadCallback[]
  readonly reads: () => number
  readonly closed: () => number
  /** Answer the oldest `count` pending reads with full chunks */
  readonly answer: (count?: number) => void
}

const createHeldSftp = (fileSize: number): HeldSftp => {
  const pending: ReadCallback[] = []
  let reads = 0
  let closed = 0
  const fake = {
    open: (_path: string, _flags: string, cb: (error: Error | undefined, handle: Buffer) => void): void => {
      cb(undefined, Buffer.from('h'))
    },
    read: (
      _handle: Buffer,
      buffer: Buffer,
      _offset: number,
      length: number,
      _position: number,
      cb: ReadCallback
    ): void => {
      reads++
      pending.push((error, _bytes, _data) => {
        cb(error, length, buffer)
      })
    },
    close: (_handle: Buffer, cb: (error: Error | undefined) => void): void => {
      closed++
      cb(undefined)
    },
    realpath: (path: string, cb: (error: Error | undefined, resolved: string) => void): void => {
      cb(undefined, path === '.' ? HOME : path)
    },
    stat: (_path: string, cb: (error: Error | undefined, stats: unknown) => void): void => {
      cb(undefined, {
        mode: 0o100644,
        size: fileSize,
        uid: 0,
        gid: 0,
        atime: 0,
        mtime: 0,
        isDirectory: (): boolean => false,
        isFile: (): boolean => true,
        isSymbolicLink: (): boolean => false
      })
    }
  }
  return {
    sftp: fake as unknown as HeldSftp['sftp'],
    pending,
    reads: () => reads,
    closed: () => closed,
    answer: (count = pending.length) => {
      for (const cb of pending.splice(0, count)) {
        cb(undefined, CHUNK, Buffer.alloc(0))
      }
    }
  }
}

const noop = (): void => undefined

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => { setImmediate(resolve) })
  }
}

describe('read-ahead window', () => {
  it('fits the window to the read-ahead budget', () => {
    expect(computeReadWindow(32 * 1024, 32, 4 * 1024 * 1024)).toBe(32)
    expect(computeReadWindow(1024 * 1024, 32, 4 * 1024 * 1024)).toBe(4)
    expect(computeReadWindow(8 * 1024 * 1024, 32, 4 * 1024 * 1024)).toBe(1)
  })

  it('starts reads only while reads in flight and waiting chunks fit', () => {
    expect(readsToStart({ nextChunkToRead: 0, totalChunks: 100, inFlight: 0, buffered: 0 }, 8)).toBe(8)
    expect(readsToStart({ nextChunkToRead: 8, totalChunks: 100, inFlight: 3, buffered: 5 }, 8)).toBe(0)
    expect(readsToStart({ nextChunkToRead: 98, totalChunks: 100, inFlight: 0, buffered: 0 }, 8)).toBe(2)
  })
})

const pipelineFor = (
  held: HeldSftp,
  fileSize: number,
  overrides: Partial<ConstructorParameters<typeof DownloadPipeline>[0]> = {}
): DownloadPipeline =>
  new DownloadPipeline({
    sftp: held.sftp,
    transferId: createTransferId('t-pipe'),
    remotePath: '/f',
    fileSize,
    chunkSize: CHUNK,
    window: 4,
    isActive: () => true,
    onChunk: () => undefined,
    onComplete: () => undefined,
    onFailure: () => undefined,
    ...overrides
  })

describe('DownloadPipeline', () => {
  it('stops reading while the client is not taking chunks', async () => {
    const held = createHeldSftp(100 * CHUNK)
    let release: () => void = noop
    const pipeline = pipelineFor(held, 100 * CHUNK, {
      // The first chunk never drains, like a client that stopped reading
      onChunk: () => new Promise<void>((resolve) => { release = resolve })
    })
    void pipeline.run()

    for (let i = 0; i < 20; i++) {
      held.answer()
      await flush()
    }
    expect(held.reads()).toBe(4)

    release()
    await flush()
    expect(held.reads()).toBeGreaterThan(4)
    pipeline.stop()
    held.answer()
  })

  it('holds at most the window when the server withholds the first chunk', async () => {
    const held = createHeldSftp(100 * CHUNK)
    void pipelineFor(held, 100 * CHUNK).run()
    await flush()
    // Answer every read except chunk 0
    const first = held.pending.shift()
    for (let i = 0; i < 20; i++) {
      held.answer()
      await flush()
    }
    expect(held.reads()).toBe(4)
    expect(first).toBeDefined()
  })

  it('stops when the transfer is no longer active and resolves once reads are back', async () => {
    const held = createHeldSftp(100 * CHUNK)
    let active = true
    const chunks: number[] = []
    const pipeline = pipelineFor(held, 100 * CHUNK, {
      isActive: () => active,
      onChunk: (chunk) => { chunks.push(chunk.chunkIndex) }
    })
    let finished = false
    void pipeline.run().then(() => { finished = true })
    held.answer(1)
    await flush()
    expect(chunks).toEqual([0])

    active = false
    pipeline.stop()
    await flush()
    expect(finished).toBe(false) // reads are still in flight
    held.answer()
    await flush()
    expect(finished).toBe(true)
    expect(held.closed()).toBe(1)
    expect(chunks).toEqual([0])
    expect(held.reads()).toBe(5)
  })

  it('sends one empty last chunk for a zero-length file', async () => {
    const held = createHeldSftp(0)
    const chunks: DownloadChunkData[] = []
    const onComplete = vi.fn()
    await pipelineFor(held, 0, {
      onChunk: (chunk) => { chunks.push(chunk) },
      onComplete
    }).run()
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toMatchObject({ chunkIndex: 0, isLast: true })
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(held.reads()).toBe(0)
  })

  it('reports a read error and stops', async () => {
    const held = createHeldSftp(10 * CHUNK)
    const onFailure = vi.fn()
    const run = pipelineFor(held, 10 * CHUNK, { onFailure }).run()
    await flush()
    held.pending.shift()?.(new Error('read failed'), 0, Buffer.alloc(0))
    held.answer()
    await run
    expect(onFailure).toHaveBeenCalledWith({ kind: 'read', message: 'read failed' })
  })

  it('stops and reports when sending a chunk fails', async () => {
    const held = createHeldSftp(10 * CHUNK)
    const onFailure = vi.fn()
    const run = pipelineFor(held, 10 * CHUNK, {
      onFailure,
      onChunk: () => Promise.reject(new Error('socket gone'))
    }).run()
    await flush()
    held.answer()
    await flush()
    held.answer()
    await run
    expect(onFailure).toHaveBeenCalledWith({ kind: 'send', message: 'socket gone' })
    expect(held.closed()).toBe(1)
  })
})

const sftpConfig: SftpConfig = {
  ...DEFAULT_SFTP_CONFIG,
  enabled: true,
  chunkSize: CHUNK,
  maxConcurrentTransfers: 2,
  timeout: 1000
}

const createService = (held: HeldSftp): SftpService => {
  const client = {
    sftp: (cb: (error: Error | undefined, sftp: unknown) => void): void => {
      cb(undefined, held.sftp)
    }
  } as unknown as SSH2Client
  return new SftpService(sftpConfig, { getSSHClient: () => client })
}

const noCallbacks = {
  onChunk: (): void => undefined,
  onProgress: (): void => undefined,
  onComplete: (): void => undefined,
  onError: (): void => undefined
}

const start = (service: SftpService, id: string): ReturnType<SftpService['startDownload']> =>
  service.startDownload({
    transferId: createTransferId(id),
    sessionId,
    connectionId,
    remotePath: `${HOME}/big`
  })

describe('SftpService download limits', () => {
  it('keeps a cancelled download counted until its reads have returned', async () => {
    const held = createHeldSftp(100 * CHUNK)
    const service = createService(held)

    expect((await start(service, 'a')).ok).toBe(true)
    expect((await start(service, 'b')).ok).toBe(true)
    const streamA = service.streamDownloadChunks(connectionId, createTransferId('a'), 100 * CHUNK, noCallbacks)
    void service.streamDownloadChunks(connectionId, createTransferId('b'), 100 * CHUNK, noCallbacks)
    await flush()

    service.cancelDownload(createTransferId('a'))
    const refused = await start(service, 'c')
    expect(refused).toMatchObject({ ok: false, error: { code: 'SFTP_MAX_TRANSFERS' } })

    // Reads of 'a' return; its pipeline stops and frees the slot
    held.answer()
    await streamA
    expect((await start(service, 'c')).ok).toBe(true)
  })

  it('repeated start and cancel never exceeds the limit or reads without bound', async () => {
    const held = createHeldSftp(100 * CHUNK)
    const service = createService(held)
    let started = 0
    for (let i = 0; i < 20; i++) {
      const result = await start(service, `t${i}`)
      if (result.ok) {
        started++
        void service.streamDownloadChunks(connectionId, createTransferId(`t${i}`), 100 * CHUNK, noCallbacks)
        await flush()
        service.cancelDownload(createTransferId(`t${i}`))
      }
    }
    expect(started).toBe(2)
    // Two downloads, each with at most its window of reads
    expect(held.reads()).toBeLessThanOrEqual(2 * 32)
  })

  it('sends no chunk after a cancel', async () => {
    const held = createHeldSftp(100 * CHUNK)
    const service = createService(held)
    const chunks: number[] = []
    expect((await start(service, 'x')).ok).toBe(true)
    const stream = service.streamDownloadChunks(connectionId, createTransferId('x'), 100 * CHUNK, {
      ...noCallbacks,
      onChunk: (chunk) => { chunks.push(chunk.chunkIndex) }
    })
    held.answer(2)
    await flush()
    expect(chunks).toEqual([0, 1])
    service.cancelDownload(createTransferId('x'))
    held.answer()
    await stream
    expect(chunks).toEqual([0, 1])
  })
})

// An exec channel that keeps writing until destroyed
const floodingClient = (): { client: SSH2Client; destroyed: () => number } => {
  let destroyed = 0
  const client = {
    exec: (_command: string, cb: (error: Error | undefined, stream: unknown) => void): void => {
      let alive = true
      const stream = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        destroy: (): void => {
          alive = false
          destroyed++
        }
      })
      cb(undefined, stream)
      const pump = (): void => {
        if (!alive) {
          return
        }
        stream.emit('data', Buffer.alloc(1024 * 1024, 0x61))
        setImmediate(pump)
      }
      setImmediate(pump)
    }
  } as unknown as SSH2Client
  return { client, destroyed: () => destroyed }
}

describe('shell backend output limits', () => {
  it('BoundedOutput stops keeping data past its limit', () => {
    const output = new BoundedOutput(10)
    expect(output.append(Buffer.from('12345')).ok).toBe(true)
    expect(output.append(Buffer.from('123456')).ok).toBe(false)
    expect(output.append(Buffer.from('1')).ok).toBe(false)
    expect(output.text()).toBe('')
  })

  it('splitChunks keeps the remainder', () => {
    const { chunks, rest } = splitChunks(Buffer.alloc(2500), CHUNK)
    expect(chunks).toHaveLength(2)
    expect(rest).toHaveLength(2500 - 2 * CHUNK)
  })

  it('fails a command whose output passes the limit and closes its channel', async () => {
    const { client, destroyed } = floodingClient()
    const service = new ShellFileService(sftpConfig, { getSSHClient: () => client })
    const result = await service.listDirectory(connectionId, sessionId, '/tmp')
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'SFTP_SESSION_ERROR', message: 'Command output exceeds the size limit' }
    })
    expect(destroyed()).toBe(1)
    expect(SFTP_LIMITS.MAX_SHELL_COMMAND_OUTPUT_BYTES).toBeLessThanOrEqual(16 * 1024 * 1024)
  })

  it('closes the channel of a command that times out', async () => {
    let destroyed = 0
    const client = {
      exec: (_command: string, cb: (error: Error | undefined, stream: unknown) => void): void => {
        cb(undefined, Object.assign(new EventEmitter(), {
          stderr: new EventEmitter(),
          destroy: (): void => { destroyed++ }
        }))
      }
    } as unknown as SSH2Client
    const service = new ShellFileService({ ...sftpConfig, timeout: 20 }, { getSSHClient: () => client })
    const result = await service.listDirectory(connectionId, sessionId, '/tmp')
    expect(result).toMatchObject({ ok: false, error: { code: 'SFTP_TIMEOUT' } })
    expect(destroyed).toBe(1)
  })
})

const channel = (): EventEmitter & { pause: ReturnType<typeof vi.fn>; resume: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> } =>
  Object.assign(new EventEmitter(), { pause: vi.fn(), resume: vi.fn(), destroy: vi.fn() })

describe('ShellDownload', () => {
  it('pauses the channel until the chunks it produced are sent', async () => {
    const ch = channel()
    let release: () => void = noop
    const download = new ShellDownload({
      channel: ch,
      transferId: createTransferId('s1'),
      chunkSize: CHUNK,
      maxBytes: 1024 * CHUNK,
      isActive: () => true,
      onChunk: () => new Promise<void>((resolve) => { release = resolve }),
      onComplete: () => undefined,
      onFailure: () => undefined
    })
    void download.run()
    ch.emit('data', Buffer.alloc(CHUNK))
    await flush()
    expect(ch.pause).toHaveBeenCalledTimes(1)
    expect(ch.resume).not.toHaveBeenCalled()
    release()
    await flush()
    expect(ch.resume).toHaveBeenCalledTimes(1)
    download.stop()
  })

  it('fails and closes the channel when data passes maxBytes', async () => {
    const ch = channel()
    const onFailure = vi.fn()
    const run = new ShellDownload({
      channel: ch,
      transferId: createTransferId('s2'),
      chunkSize: CHUNK,
      maxBytes: 2 * CHUNK,
      isActive: () => true,
      onChunk: () => undefined,
      onComplete: () => undefined,
      onFailure
    }).run()
    ch.emit('data', Buffer.alloc(3 * CHUNK))
    await run
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ kind: 'too-large' }))
    expect(ch.destroy).toHaveBeenCalled()
  })

  it('stops without sending once the transfer is cancelled', async () => {
    const ch = channel()
    let active = true
    const onChunk = vi.fn()
    const run = new ShellDownload({
      channel: ch,
      transferId: createTransferId('s3'),
      chunkSize: CHUNK,
      maxBytes: 1024 * CHUNK,
      isActive: () => active,
      onChunk,
      onComplete: () => undefined,
      onFailure: () => undefined
    }).run()
    active = false
    ch.emit('data', Buffer.alloc(CHUNK))
    await run
    expect(onChunk).not.toHaveBeenCalled()
    expect(ch.destroy).toHaveBeenCalled()
  })
})
