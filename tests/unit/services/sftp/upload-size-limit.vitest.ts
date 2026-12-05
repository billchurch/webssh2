/**
 * Upload size: the bytes written never pass the size the upload declared
 * (which was checked against maxFileSize when it started).
 *
 * @module tests/unit/services/sftp/upload-size-limit
 */

import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Client as SSH2Client } from 'ssh2'
import { SftpService } from '../../../../app/services/sftp/sftp-service.js'
import { ShellFileService } from '../../../../app/services/sftp/shell-file-service.js'
import { TransferManager } from '../../../../app/services/sftp/transfer-manager.js'
import type { FileService } from '../../../../app/services/sftp/file-service.js'
import { DEFAULT_SFTP_CONFIG } from '../../../../app/config/default-config.js'
import type { SftpConfig } from '../../../../app/types/config.js'
import {
  createConnectionId,
  createSessionId,
  createTransferId
} from '../../../../app/types/branded.js'
import { TEST_USERNAME } from '../../../test-constants.js'

const HOME = `/home/${TEST_USERNAME}`
const CHUNK = 1024
const connectionId = createConnectionId('conn-upload-size')
const sessionId = createSessionId('session-upload-size')
const transferId = createTransferId('upload-size')

const sftpConfig: SftpConfig = {
  ...DEFAULT_SFTP_CONFIG,
  enabled: true,
  chunkSize: CHUNK,
  timeout: 1000
}

interface WriteLog {
  writes: number
  closed: number
}

const sftpClient = (log: WriteLog): SSH2Client => {
  const fake = {
    open: (_p: string, _f: string, cb: (e: Error | undefined, h: Buffer) => void): void => {
      cb(undefined, Buffer.from('h'))
    },
    write: (
      _h: Buffer, _d: Buffer, _o: number, _l: number, _pos: number,
      cb: (e: Error | undefined) => void
    ): void => {
      log.writes++
      cb(undefined)
    },
    close: (_h: Buffer, cb: (e: Error | undefined) => void): void => {
      log.closed++
      cb(undefined)
    },
    realpath: (path: string, cb: (e: Error | undefined, r: string) => void): void => {
      cb(undefined, path === '.' ? HOME : path)
    }
  }
  return {
    sftp: (cb: (e: Error | undefined, s: unknown) => void): void => { cb(undefined, fake) }
  } as unknown as SSH2Client
}

const shellClient = (log: WriteLog): SSH2Client => ({
  exec: (_command: string, cb: (e: Error | undefined, stream: unknown) => void): void => {
    cb(undefined, Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      write: (_d: Buffer, done: (e?: Error | null) => void): boolean => {
        log.writes++
        done(null)
        return true
      },
      end: (): void => undefined,
      destroy: (): void => { log.closed++ }
    }))
  }
}) as unknown as SSH2Client

const backends: ReadonlyArray<[string, (log: WriteLog) => FileService]> = [
  ['sftp', (log) => new SftpService(sftpConfig, { getSSHClient: () => sftpClient(log) })],
  ['shell', (log) => new ShellFileService(sftpConfig, { getSSHClient: () => shellClient(log) })]
]

const chunk = (chunkIndex: number, size: number, isLast = false): Parameters<FileService['processUploadChunk']>[0] => ({
  transferId,
  chunkIndex,
  data: Buffer.alloc(size),
  isLast
})

const startUpload = async (service: FileService, fileSize: number): Promise<void> => {
  const started = await service.startUpload({
    transferId,
    sessionId,
    connectionId,
    remotePath: `${HOME}/upload.bin`,
    fileName: 'upload.bin',
    fileSize,
    overwrite: true
  })
  expect(started.ok).toBe(true)
}

describe.each(backends)('%s backend upload size', (_name, create) => {
  it('stops an upload whose bytes pass its declared size and closes the file', async () => {
    const log: WriteLog = { writes: 0, closed: 0 }
    const service = create(log)
    await startUpload(service, 1)

    const result = await service.processUploadChunk(chunk(0, CHUNK))
    expect(result).toMatchObject({ ok: false, error: { code: 'SFTP_FILE_TOO_LARGE', transferId } })
    expect(log.writes).toBe(0)
    expect(log.closed).toBe(1)

    // The upload is gone, as after a cancel
    const next = await service.processUploadChunk(chunk(1, CHUNK))
    expect(next).toMatchObject({ ok: false, error: { code: 'SFTP_INVALID_REQUEST' } })
    expect(log.writes).toBe(0)
  })

  it('stops at the chunk that crosses the declared size', async () => {
    const log: WriteLog = { writes: 0, closed: 0 }
    const service = create(log)
    await startUpload(service, CHUNK + 1)

    expect((await service.processUploadChunk(chunk(0, CHUNK))).ok).toBe(true)
    const crossing = await service.processUploadChunk(chunk(1, CHUNK))
    expect(crossing).toMatchObject({ ok: false, error: { code: 'SFTP_FILE_TOO_LARGE' } })
    expect(log.writes).toBe(1)
  })

  it('accepts an upload of exactly its declared size', async () => {
    const log: WriteLog = { writes: 0, closed: 0 }
    const service = create(log)
    await startUpload(service, 2 * CHUNK)

    expect((await service.processUploadChunk(chunk(0, CHUNK))).ok).toBe(true)
    expect((await service.processUploadChunk(chunk(1, CHUNK, true))).ok).toBe(true)
    expect(log.writes).toBe(2)
  })
})

const start = (manager: TransferManager, direction: 'upload' | 'download'): void => {
  manager.startTransfer({
    transferId,
    sessionId,
    direction,
    remotePath: `${HOME}/f`,
    fileName: 'f',
    totalBytes: 10
  })
  manager.activateTransfer(transferId)
}

describe('TransferManager upload size', () => {
  it('refuses an upload chunk past the declared size', () => {
    const manager = new TransferManager({ maxConcurrentTransfers: 2, defaultRateLimitBytesPerSec: 0 })
    start(manager, 'upload')
    expect(manager.updateProgress(transferId, 0, 10).ok).toBe(true)
    expect(manager.updateProgress(transferId, 1, 1)).toMatchObject({
      ok: false,
      error: { code: 'SIZE_EXCEEDED' }
    })
  })

  it('leaves downloads alone', () => {
    const manager = new TransferManager({ maxConcurrentTransfers: 2, defaultRateLimitBytesPerSec: 0 })
    start(manager, 'download')
    expect(manager.updateProgress(transferId, 0, 11).ok).toBe(true)
  })
})
