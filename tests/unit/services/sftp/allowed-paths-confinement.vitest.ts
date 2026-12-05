/**
 * allowedPaths confinement
 *
 * The path an SFTP operation finally uses (after `~` expansion and
 * normalisation) must sit inside one of the configured allowed paths.
 *
 * @module tests/unit/services/sftp/allowed-paths-confinement
 */

import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import type { Client as SSH2Client, SFTPWrapper } from 'ssh2'
import {
  validatePath,
  type PathValidationOptions
} from '../../../../app/services/sftp/path-validator.js'
import { SftpService, type DownloadStreamCallbacks } from '../../../../app/services/sftp/sftp-service.js'
import { ShellFileService } from '../../../../app/services/sftp/shell-file-service.js'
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

/** Pass `null` as homeDir for a home directory that is not known */
const options = (
  allowedPaths: readonly string[] | null,
  home: string | null = HOME
): PathValidationOptions => ({
  allowedPaths,
  blockedExtensions: [],
  checkExtension: false,
  homeDir: home ?? undefined
})

type Expected = { readonly ok: string } | { readonly error: string }

interface Case {
  readonly path: string
  readonly expected: Expected
}

const runCases = (allowed: readonly string[], cases: readonly Case[]): void => {
  it.each(cases)('$path', ({ path, expected }) => {
    const result = validatePath(path, options(allowed))
    if ('ok' in expected) {
      expect(result).toEqual({ ok: true, value: expected.ok })
    } else {
      expect(result.ok).toBe(false)
      expect(result.ok ? undefined : result.error.code).toBe(expected.error)
    }
  })
}

describe('validatePath with allowedPaths', () => {
  describe('without a home directory', () => {
    const poc: PathValidationOptions = {
      allowedPaths: ['~/uploads'],
      blockedExtensions: [],
      checkExtension: false
    }

    it.each(['~/.ssh/id_rsa', '~/../../../etc/passwd', '/etc/passwd'])('rejects %s', (path) => {
      expect(validatePath(path, poc).ok).toBe(false)
    })
  })

  describe('allowedPaths: [~/uploads]', () => {
    runCases(['~/uploads'], [
      { path: '~/.ssh/id_rsa', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/../../../etc/passwd', expected: { error: 'PATH_TRAVERSAL' } },
      { path: '~/../../etc/passwd', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '/etc/passwd', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/uploads/../.ssh', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/uploads/../.ssh/id_rsa', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/uploads2', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/uploads2/file.txt', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '.', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '.ssh/id_rsa', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '../../etc/passwd', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '/..', expected: { error: 'PATH_TRAVERSAL' } },
      { path: `${HOME}/uploads/../../../..`, expected: { error: 'PATH_TRAVERSAL' } },
      { path: '~root/.ssh/id_rsa', expected: { error: 'INVALID_PATH' } },
      { path: '~root', expected: { error: 'INVALID_PATH' } },
      { path: String.raw`~/uploads\..\.ssh`, expected: { error: 'INVALID_PATH' } },
      { path: '~/uploads', expected: { ok: `${HOME}/uploads` } },
      { path: '~/uploads/', expected: { ok: `${HOME}/uploads` } },
      { path: '~//uploads//a/./b.txt', expected: { ok: `${HOME}/uploads/a/b.txt` } },
      { path: '~/uploads/a/../b.txt', expected: { ok: `${HOME}/uploads/b.txt` } },
      { path: `${HOME}/uploads/file.txt`, expected: { ok: `${HOME}/uploads/file.txt` } },
      { path: `${HOME}/uploads2`, expected: { error: 'PATH_FORBIDDEN' } },
      { path: `//${HOME}/uploads`, expected: { ok: `${HOME}/uploads` } },
      { path: 'uploads/file.txt', expected: { ok: `${HOME}/uploads/file.txt` } },
      { path: '~/uploads/%2e%2e/x', expected: { ok: `${HOME}/uploads/%2e%2e/x` } },
      { path: '~/uploads/‥/x', expected: { ok: `${HOME}/uploads/‥/x` } },
      { path: '~/uploads∕..∕.ssh', expected: { error: 'PATH_FORBIDDEN' } }
    ])
  })

  describe('allowedPaths with a trailing slash: [~/uploads/]', () => {
    runCases(['~/uploads/'], [
      { path: '~/uploads/file.txt', expected: { ok: `${HOME}/uploads/file.txt` } },
      { path: '~/uploads2', expected: { error: 'PATH_FORBIDDEN' } }
    ])
  })

  describe('absolute allowedPaths: [/srv/data, /opt/share]', () => {
    runCases(['/srv/data', '/opt/share'], [
      { path: '/srv/data', expected: { ok: '/srv/data' } },
      { path: '/srv/data/', expected: { ok: '/srv/data' } },
      { path: '/srv/data/a/b.txt', expected: { ok: '/srv/data/a/b.txt' } },
      { path: '/opt/share/x', expected: { ok: '/opt/share/x' } },
      { path: '/srv/database', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '/srv/data/../secret', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '/srv', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~', expected: { error: 'PATH_FORBIDDEN' } },
      { path: '~/../../srv/data/x', expected: { ok: '/srv/data/x' } }
    ])
  })

  describe('allowedPaths: [~] confines to the home directory', () => {
    runCases(['~'], [
      { path: '~', expected: { ok: HOME } },
      { path: '~/.ssh/id_rsa', expected: { ok: `${HOME}/.ssh/id_rsa` } },
      { path: '~/../other', expected: { error: 'PATH_FORBIDDEN' } },
      { path: `/home/${TEST_USERNAME}2`, expected: { error: 'PATH_FORBIDDEN' } }
    ])
  })

  describe('allowedPaths: [/] allows any path that stays under the root', () => {
    runCases(['/'], [
      { path: '/etc/passwd', expected: { ok: '/etc/passwd' } },
      { path: '~', expected: { ok: HOME } },
      { path: '/../etc/passwd', expected: { error: 'PATH_TRAVERSAL' } }
    ])
  })

  describe('ignored allowedPaths entries', () => {
    it('does not treat an empty entry as the home directory', () => {
      expect(validatePath('~/x', options(['']))).toMatchObject({ ok: false })
    })

    it('ignores a ~user entry instead of guessing its home', () => {
      expect(validatePath('/root/x', options(['~root']))).toMatchObject({ ok: false })
    })
  })

  it('fails closed when the home directory is needed but unknown', () => {
    const result = validatePath('~/uploads/x', options(['~/uploads'], null))
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_PATH' } })
  })

  it('needs no home directory when the path and every allowed path are absolute', () => {
    const result = validatePath('/srv/data/x', options(['/srv/data'], null))
    expect(result).toEqual({ ok: true, value: '/srv/data/x' })
  })

  it('fails closed on a home directory that is not absolute', () => {
    const result = validatePath('~/uploads/x', options(['~/uploads'], 'relative/home'))
    expect(result.ok).toBe(false)
  })

  it('checks blocked extensions on the final path', () => {
    const result = validatePath('~/uploads/run.sh/', {
      ...options(['~/uploads']),
      blockedExtensions: ['.sh'],
      checkExtension: true
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'EXTENSION_BLOCKED' } })
  })

  describe('without allowedPaths (unchanged behaviour)', () => {
    it.each([
      ['~/.ssh/id_rsa', '~/.ssh/id_rsa'],
      ['/etc/passwd', '/etc/passwd'],
      ['~', '~'],
      ['docs/file.txt', 'docs/file.txt']
    ])('%s -> %s', (path, expected) => {
      expect(validatePath(path, options(null))).toEqual({ ok: true, value: expected })
      expect(validatePath(path, options([]))).toEqual({ ok: true, value: expected })
    })
  })
})

// ---------------------------------------------------------------------------
// Operation layer
// ---------------------------------------------------------------------------

const connectionId = createConnectionId('conn-1')
const sessionId = createSessionId('session-1')

const configWith = (allowedPaths: string[] | null): SftpConfig => ({
  ...DEFAULT_SFTP_CONFIG,
  enabled: true,
  allowedPaths,
  timeout: 1000
})

type Callback<T> = (error: Error | undefined, value: T) => void

interface FakeSftp {
  readonly calls: string[]
  readonly sftp: SFTPWrapper
}

const fileStats = {
  mode: 0o100644,
  size: 1,
  uid: 0,
  gid: 0,
  atime: 0,
  mtime: 0,
  isDirectory: (): boolean => false,
  isFile: (): boolean => true,
  isSymbolicLink: (): boolean => false
}

const createFakeSftp = (): FakeSftp => {
  const calls: string[] = []
  const record = (op: string, path: string): void => {
    calls.push(`${op} ${path}`)
  }
  const fake = {
    realpath: (path: string, cb: Callback<string>): void => {
      record('realpath', path)
      cb(undefined, path === '.' ? HOME : path)
    },
    // Listings open the directory and read it batch by batch
    opendir: (path: string, cb: Callback<Buffer>): void => {
      record('readdir', path)
      cb(undefined, Buffer.from('d'))
    },
    readdir: (_handle: Buffer, cb: (error: Error | undefined, list: unknown[] | false) => void): void => {
      cb(Object.assign(new Error('EOF'), { code: 1 }), false)
    },

    stat: (path: string, cb: Callback<typeof fileStats>): void => {
      record('stat', path)
      cb(undefined, fileStats)
    },
    mkdir: (path: string, _attrs: unknown, cb: (error: Error | undefined) => void): void => {
      record('mkdir', path)
      cb(undefined)
    },
    unlink: (path: string, cb: (error: Error | undefined) => void): void => {
      record('unlink', path)
      cb(undefined)
    },
    rmdir: (path: string, cb: (error: Error | undefined) => void): void => {
      record('rmdir', path)
      cb(undefined)
    },
    open: (path: string, _flags: string, cb: Callback<Buffer>): void => {
      record('open', path)
      cb(undefined, Buffer.from('h'))
    },
    read: (
      _handle: Buffer,
      buffer: Buffer,
      _offset: number,
      length: number,
      _position: number,
      cb: (error: Error | undefined, bytesRead: number, data: Buffer) => void
    ): void => {
      cb(undefined, length, buffer)
    },
    close: (_handle: Buffer, cb: (error: Error | undefined) => void): void => {
      cb(undefined)
    },
    end: (): void => undefined
  }
  return { calls, sftp: fake as unknown as SFTPWrapper }
}

const createSftpService = (allowedPaths: string[] | null): { service: SftpService; calls: string[] } => {
  const { calls, sftp } = createFakeSftp()
  const client = {
    sftp: (cb: Callback<SFTPWrapper>): void => {
      cb(undefined, sftp)
    }
  } as unknown as SSH2Client
  const service = new SftpService(configWith(allowedPaths), { getSSHClient: () => client })
  return { service, calls }
}

type Operation = readonly [
  name: string,
  run: (service: FileService, path: string) => Promise<{ readonly ok: boolean }>
]

const startUpload: Operation = ['startUpload', (s, p) => s.startUpload({
  transferId: createTransferId('t-up'),
  sessionId,
  connectionId,
  remotePath: p,
  fileName: 'f.txt',
  fileSize: 1,
  overwrite: true
})]

const startDownload: Operation = ['startDownload', (s, p) => s.startDownload({
  transferId: createTransferId('t-down'),
  sessionId,
  connectionId,
  remotePath: p
})]

const stat: Operation = ['stat', (s, p) => s.stat(connectionId, sessionId, p)]

/** Every operation that takes a client path */
const operations: readonly Operation[] = [
  ['listDirectory', (s, p) => s.listDirectory(connectionId, sessionId, p)],
  stat,
  ['mkdir', (s, p) => s.mkdir(connectionId, sessionId, p)],
  ['delete', (s, p) => s.delete(connectionId, sessionId, p)],
  startUpload,
  startDownload
]

/** Paths that must be refused under allowedPaths: ['~/uploads'] */
const ESCAPING_PATHS = [
  '~/.ssh/id_rsa',
  '~/../../../etc/passwd',
  '~/uploads/../.ssh/id_rsa',
  '~/uploads2/f.txt',
  '/etc/passwd'
] as const

const refusalCases = (
  ops: readonly Operation[]
): Array<readonly [string, string, Operation[1]]> =>
  ops.flatMap(([name, run]) => ESCAPING_PATHS.map(path => [name, path, run] as const))

/** Paths touched by anything other than the home lookup */
const operationPaths = (calls: readonly string[]): string[] =>
  calls.filter(call => call !== 'realpath .')

describe('SftpService checks the expanded path', () => {
  it.each([
    '~/.ssh',
    '~/../../../etc',
    '~/uploads/../.ssh',
    '~/uploads2',
    '/etc'
  ])('listDirectory(%s) is refused without touching the remote path', async (path) => {
    const { service, calls } = createSftpService(['~/uploads'])
    const result = await service.listDirectory(connectionId, sessionId, path)
    expect(result.ok).toBe(false)
    expect(operationPaths(calls)).toEqual([])
  })

  it('lists an allowed directory at its expanded path', async () => {
    const { service, calls } = createSftpService(['~/uploads'])
    const result = await service.listDirectory(connectionId, sessionId, '~/uploads/a/..')
    expect(result).toMatchObject({ ok: true, value: { path: `${HOME}/uploads` } })
    expect(operationPaths(calls)).toEqual([`readdir ${HOME}/uploads`])
  })

  it('accepts the absolute form a listing returned', async () => {
    const { service, calls } = createSftpService(['~/uploads'])
    const result = await service.stat(connectionId, sessionId, `${HOME}/uploads/f.txt`)
    expect(result.ok).toBe(true)
    expect(operationPaths(calls)).toEqual([`stat ${HOME}/uploads/f.txt`])
  })

  it.each(refusalCases(operations))(
    '%s refuses %s when only ~/uploads is allowed',
    async (_name, path, run) => {
      const { service, calls } = createSftpService(['~/uploads'])
      const result = await run(service, path)
      expect(result.ok).toBe(false)
      expect(operationPaths(calls)).toEqual([])
    }
  )

  it.each(operations)('%s runs at the expanded path of ~/uploads/f.txt', async (_name, run) => {
    const { service, calls } = createSftpService(['~/uploads'])
    const result = await run(service, '~/uploads/f.txt')
    expect(result.ok).toBe(true)
    const touched = operationPaths(calls)
    expect(touched.length).toBeGreaterThan(0)
    expect(touched.every(call => call.endsWith(` ${HOME}/uploads/f.txt`))).toBe(true)
  })

  it('streams a download from the path startDownload validated', async () => {
    const { service, calls } = createSftpService(['~/uploads'])
    const transferId = createTransferId('t-stream')
    const started = await service.startDownload({
      transferId,
      sessionId,
      connectionId,
      remotePath: '~/uploads/f.txt'
    })
    expect(started.ok).toBe(true)
    calls.length = 0
    const errors: unknown[] = []
    await service.streamDownloadChunks(connectionId, transferId, 1, {
      onChunk: () => undefined,
      onProgress: () => undefined,
      onComplete: () => undefined,
      onError: (error) => { errors.push(error) }
    })
    expect(errors).toEqual([])
    expect(calls).toContain(`open ${HOME}/uploads/f.txt`)
  })

  it('refuses to stream a download that was never started', async () => {
    const { service, calls } = createSftpService(['~/uploads'])
    const errors: unknown[] = []
    await service.streamDownloadChunks(connectionId, createTransferId('t-none'), 1, {
      onChunk: () => undefined,
      onProgress: () => undefined,
      onComplete: () => undefined,
      onError: (error) => { errors.push(error) }
    })
    expect(errors).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it('leaves operations unconfined when allowedPaths is not set', async () => {
    const { service, calls } = createSftpService(null)
    const result = await service.listDirectory(connectionId, sessionId, '~/.ssh')
    expect(result).toMatchObject({ ok: true, value: { path: `${HOME}/.ssh` } })
    expect(operationPaths(calls)).toEqual([`readdir ${HOME}/.ssh`])
  })
})

/** `ls -l` line for a one-byte file at the path an `ls -lad -- '<path>'` command names */
const lsLineFor = (command: string): string => {
  const quoted = command.slice(command.indexOf("'") + 1, command.lastIndexOf("'"))
  return `-rw-r--r-- 1 ${TEST_USERNAME} ${TEST_USERNAME} 1 Jan  1 00:00 ${quoted}\n`
}

const shellStdout = (command: string): string => {
  if (command === 'echo ~') {
    return `${HOME}\n`
  }
  return command.startsWith('ls -lad ') ? lsLineFor(command) : ''
}

const createShellService = (
  allowedPaths: string[] | null
): { service: ShellFileService; commands: string[] } => {
  const commands: string[] = []
  const client = {
    exec: (command: string, cb: (error: Error | undefined, stream: unknown) => void): void => {
      commands.push(command)
      const stream = Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
      cb(undefined, stream)
      setImmediate(() => {
        stream.emit('data', Buffer.from(shellStdout(command)))
        stream.emit('end')
        stream.emit('close', 0)
      })
    }
  } as unknown as SSH2Client
  const service = new ShellFileService(configWith(allowedPaths), { getSSHClient: () => client })
  return { service, commands }
}

/** Commands other than the home lookup */
const operationCommands = (commands: readonly string[]): string[] =>
  commands.filter(command => command !== 'echo ~')

/** Shell backend operations that can succeed (it does not support mkdir or delete) */
const shellOperations: readonly Operation[] = operations.filter(
  ([name]) => name !== 'mkdir' && name !== 'delete'
)

const noopCallbacks = (errors: unknown[]): DownloadStreamCallbacks => ({
  onChunk: () => undefined,
  onProgress: () => undefined,
  onComplete: () => undefined,
  onError: (error) => { errors.push(error) }
})

describe('ShellFileService checks the expanded path', () => {
  it.each(refusalCases(operations))(
    '%s refuses %s when only ~/uploads is allowed',
    async (_name, path, run) => {
      const { service, commands } = createShellService(['~/uploads'])
      const result = await run(service, path)
      expect(result.ok).toBe(false)
      expect(operationCommands(commands)).toEqual([])
    }
  )

  it.each(shellOperations)('%s runs at the expanded path of ~/uploads/f.txt', async (_name, run) => {
    const { service, commands } = createShellService(['~/uploads'])
    const result = await run(service, '~/uploads/f.txt')
    expect(result.ok).toBe(true)
    const issued = operationCommands(commands)
    expect(issued.length).toBeGreaterThan(0)
    expect(issued.every(command => command.endsWith(` '${HOME}/uploads/f.txt'`))).toBe(true)
  })

  it('lists an allowed directory at its expanded path', async () => {
    const { service, commands } = createShellService(['~/uploads'])
    const result = await service.listDirectory(connectionId, sessionId, '~/uploads')
    expect(result).toMatchObject({ ok: true, value: { path: `${HOME}/uploads` } })
    expect(operationCommands(commands)).toEqual([`ls -la -- '${HOME}/uploads'`])
  })

  it('streams a download from the path startDownload validated', async () => {
    const { service, commands } = createShellService(['~/uploads'])
    const transferId = createTransferId('t-down')
    const started = await startDownload[1](service, '~/uploads/f.txt')
    expect(started.ok).toBe(true)
    const errors: unknown[] = []
    await service.streamDownloadChunks(connectionId, transferId, 1, noopCallbacks(errors))
    expect(errors).toEqual([])
    expect(commands).toContain(`cat -- '${HOME}/uploads/f.txt'`)
  })
})

describe('ShellFileService keeps paths out of option parsing', () => {
  it.each([
    ['listDirectory', '-R', "ls -la -- '-R'"],
    ['stat', '--help', "ls -lad -- '--help'"],
    ['startDownload', '-n', "ls -lad -- '-n'"],
    ['startUpload', '-n', "cat > '-n'"]
  ] as const)('%s(%s) issues %s', async (name, path, expected) => {
    const { service, commands } = createShellService(null)
    const operation = operations.find(([opName]) => opName === name)
    await operation?.[1](service, path)
    expect(commands).toContain(expected)
  })

  it('streams a download whose path starts with -', async () => {
    const { service, commands } = createShellService(null)
    const started = await startDownload[1](service, '-n')
    expect(started.ok).toBe(true)
    await service.streamDownloadChunks(connectionId, createTransferId('t-down'), 1, noopCallbacks([]))
    expect(commands).toContain("cat -- '-n'")
  })
})

describe('the panel start (a listing of ~) under allowedPaths', () => {
  it('begins at the first allowed path, expanded, when ~ is not allowed (sftp)', async () => {
    const { service, calls } = createSftpService(['~/uploads', '/srv/data'])
    const result = await service.listDirectory(connectionId, sessionId, '~')
    expect(result).toMatchObject({ ok: true, value: { path: `${HOME}/uploads` } })
    expect(operationPaths(calls)).toEqual([`readdir ${HOME}/uploads`])
  })

  it('begins at an absolute first allowed path (sftp)', async () => {
    const { service } = createSftpService(['/srv/data', '~/uploads'])
    const result = await service.listDirectory(connectionId, sessionId, '~')
    expect(result).toMatchObject({ ok: true, value: { path: '/srv/data' } })
  })

  it('skips an empty entry when choosing where to begin', async () => {
    const { service } = createSftpService(['', '/srv/data'])
    const result = await service.listDirectory(connectionId, sessionId, '~')
    expect(result).toMatchObject({ ok: true, value: { path: '/srv/data' } })
  })

  it('stays at ~ when the home directory is allowed', async () => {
    const { service } = createSftpService(['/home'])
    const result = await service.listDirectory(connectionId, sessionId, '~')
    expect(result).toMatchObject({ ok: true, value: { path: HOME } })
  })

  it('stays at ~ without allowedPaths', async () => {
    const { service } = createSftpService(null)
    expect((await service.listDirectory(connectionId, sessionId, '~')).ok).toBe(true)
  })

  it('still refuses other paths outside the allowed ones', async () => {
    const { service } = createSftpService(['~/uploads'])
    expect((await service.listDirectory(connectionId, sessionId, '~/.ssh')).ok).toBe(false)
    expect((await service.stat(connectionId, sessionId, '~')).ok).toBe(false)
  })

  it('begins at the first allowed path, expanded, when ~ is not allowed (shell)', async () => {
    const { service, commands } = createShellService(['~/uploads'])
    const result = await service.listDirectory(connectionId, sessionId, '~')
    expect(result).toMatchObject({ ok: true, value: { path: `${HOME}/uploads` } })
    expect(operationCommands(commands)).toEqual([`ls -la -- '${HOME}/uploads'`])
  })
})
