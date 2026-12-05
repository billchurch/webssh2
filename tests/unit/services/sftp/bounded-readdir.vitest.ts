// tests/unit/services/sftp/bounded-readdir.vitest.ts
// Directory listings stop at the entry cap or the deadline, and always
// close their handle.

import { describe, expect, it, vi } from 'vitest'
import type { FileEntry } from 'ssh2'
import {
  ListingBusyError,
  entryCost,
  jsonStringBytes,
  readDirectoryBounded,
  type BoundedReaddirSftp
} from '../../../../app/services/sftp/bounded-readdir.js'

const entry = (name: string): FileEntry =>
  ({ filename: name, longname: name, attrs: {} }) as unknown as FileEntry

const eof = (): Error => Object.assign(new Error('EOF'), { code: 1 })

function fakeSftp(script: Array<FileEntry[] | 'eof' | Error> | 'endless'): BoundedReaddirSftp & {
  readonly reads: () => number
  readonly closed: () => boolean
} {
  let reads = 0
  let closed = false
  const sftp = {
    opendir: (_path: string, cb: (error: Error | undefined, handle: Buffer) => void): void => {
      cb(undefined, Buffer.from('d'))
    },
    readdir: (_handle: Buffer, cb: (error: Error | undefined, list: FileEntry[] | false) => void): void => {
      const batch = script === 'endless' ? [entry('x'), entry('y')] : (script.at(reads) ?? 'eof')
      reads++
      if (batch === 'eof') {
        cb(eof(), false)
      } else if (batch instanceof Error) {
        cb(batch, false)
      } else {
        cb(undefined, batch)
      }
    },
    close: (_handle: Buffer, cb: (error: Error | undefined) => void): void => {
      closed = true
      cb(undefined)
    },
    reads: () => reads,
    closed: () => closed
  }
  return sftp as unknown as ReturnType<typeof fakeSftp>
}

interface ListResult {
  readonly error: Error | undefined
  readonly entries: FileEntry[]
  readonly truncated: boolean
  readonly omitted: number
}

const LIMITS = { maxBytes: 1024 * 1024, maxNameLength: 255 }

const run = (
  sftp: BoundedReaddirSftp,
  maxEntries: number,
  deadline = Number.MAX_SAFE_INTEGER,
  now?: () => number
): Promise<ListResult> =>
  new Promise<{ error: Error | undefined; entries: FileEntry[] }>((resolve) => {
    readDirectoryBounded(
      sftp,
      '/d',
      { ...LIMITS, maxEntries, deadline, ...(now === undefined ? {} : { now }) },
      (error, listing) => {
        resolve({ error, ...listing })
      }
    )
  })

describe('readDirectoryBounded', () => {
  it('reads to the end of a normal directory', async () => {
    const sftp = fakeSftp([[entry('a'), entry('b')], [entry('c')], 'eof'])
    const result = await run(sftp, 100)
    expect(result.entries.map((e) => e.filename)).toEqual(['a', 'b', 'c'])
    expect(result.error).toBeUndefined()
    expect(sftp.closed()).toBe(true)
  })

  it('stops a listing that never ends at the cap', async () => {
    const sftp = fakeSftp('endless')
    const result = await run(sftp, 11)
    expect(result.entries).toHaveLength(11)
    expect(result.truncated).toBe(true)
    expect(sftp.reads()).toBe(6)
    expect(sftp.closed()).toBe(true)
  })

  it('stops at the deadline', async () => {
    const sftp = fakeSftp('endless')
    let time = 0
    const now = vi.fn(() => {
      time += 10
      return time
    })
    const result = await run(sftp, 1_000_000, 35, now)
    expect(result.entries.length).toBeLessThan(10)
    expect(sftp.closed()).toBe(true)
  })

  it('reports an error other than end of directory', async () => {
    const sftp = fakeSftp([[entry('a')], new Error('permission denied')])
    const result = await run(sftp, 100)
    expect(result.error?.message).toBe('permission denied')
    expect(sftp.closed()).toBe(true)
  })

  it('drops entries whose name is longer than any file system allows, and counts them', async () => {
    const sftp = fakeSftp([[entry('ok'), entry('n'.repeat(256)), entry('fine')], 'eof'])
    const result = await run(sftp, 100)
    expect(result.entries.map((e) => e.filename)).toEqual(['ok', 'fine'])
    expect(result.omitted).toBe(1)
    expect(result.truncated).toBe(false)
  })

  it('stops at the byte cap and flags the listing truncated', async () => {
    const sftp = fakeSftp('endless')
    const result = await new Promise<ListResult>((resolve) => {
      readDirectoryBounded(
        sftp,
        '/d',
        { maxEntries: 1_000_000, maxBytes: 5 * entryCost('x', jsonStringBytes('/d')), maxNameLength: 255, deadline: Number.MAX_SAFE_INTEGER },
        (error, listing) => {
          resolve({ error, ...listing })
        }
      )
    })
    expect(result.entries).toHaveLength(5)
    expect(result.truncated).toBe(true)
    expect(sftp.closed()).toBe(true)
  })

  it('counts each entry with its full path, so a long directory path stops the listing sooner', async () => {
    // Every entry's path repeats the directory's: at a 3,600-character path
    // 10,000 entries made a reply of tens of megabytes while the names
    // alone stayed under the cap
    const longPath = `/${'p'.repeat(3600)}`
    const sftp = fakeSftp('endless')
    const grown: number[] = []
    const maxBytes = 1024 * 1024
    const result = await new Promise<ListResult>((resolve) => {
      readDirectoryBounded(
        sftp,
        longPath,
        {
          maxEntries: 10_000,
          maxBytes,
          maxNameLength: 255,
          deadline: Number.MAX_SAFE_INTEGER,
          budget: {
            grow: (bytes) => {
              grown.push(bytes)
              return true
            }
          }
        },
        (error, listing) => {
          resolve({ error, ...listing })
        }
      )
    })
    expect(result.truncated).toBe(true)
    const replyBytes = result.entries.reduce(
      (total, entry) => total + Buffer.byteLength(JSON.stringify({ name: entry.filename, path: `${longPath}/${entry.filename}` })),
      0
    )
    expect(replyBytes).toBeLessThanOrEqual(maxBytes)
    expect(result.entries.length).toBeLessThan(300)
    expect(grown.every((bytes) => bytes > 3600)).toBe(true)
  })

  it('counts a name at its size as JSON', () => {
    expect(entryCost('a', 4)).toBe(3 + 4 + 3 + 256)
    expect(jsonStringBytes('\u0001')).toBe(8)
  })

  it('stops with a busy error when the budget refuses room', async () => {
    const sftp = fakeSftp('endless')
    let room = 3
    const result = await new Promise<ListResult>((resolve) => {
      readDirectoryBounded(
        sftp,
        '/d',
        {
          maxEntries: 1_000_000,
          maxBytes: 1024 * 1024,
          maxNameLength: 255,
          deadline: Number.MAX_SAFE_INTEGER,
          budget: { grow: () => room-- > 0 }
        },
        (error, listing) => {
          resolve({ error, ...listing })
        }
      )
    })
    expect(result.error).toBeInstanceOf(ListingBusyError)
    expect(result.entries).toHaveLength(3)
    expect(sftp.closed()).toBe(true)
  })

  it('keeps only the numeric attributes, never the attributes object or its extended data', async () => {
    // ssh2 puts extended attributes in attrs.extended as buffers sliced from
    // the reply packet; keeping the object would pin the whole packet
    const packet = Buffer.alloc(256 * 1024)
    const attrs = {
      mode: 0o100644,
      uid: 1000,
      gid: 1001,
      size: 42,
      atime: 1_700_000_000,
      mtime: 1_700_000_100,
      extended: { 'vendor@example': packet.subarray(0, 250_000) }
    }
    const sftp = fakeSftp([[{ filename: 'a', longname: 'x', attrs }], 'eof'])
    const result = await run(sftp, 100)
    const kept = result.entries[0]?.attrs
    expect(kept).not.toBe(attrs)
    expect(kept).toEqual({
      mode: 0o100644,
      uid: 1000,
      gid: 1001,
      size: 42,
      atime: 1_700_000_000,
      mtime: 1_700_000_100
    })
    expect(Object.getPrototypeOf(kept)).toBe(Object.prototype)
  })

  it('keeps 0 for an attribute the server left out', async () => {
    const sftp = fakeSftp([[{ filename: 'a', longname: '', attrs: { mode: 0o040755 } } as unknown as FileEntry], 'eof'])
    const result = await run(sftp, 100)
    expect(result.entries[0]?.attrs).toEqual({ mode: 0o040755, uid: 0, gid: 0, size: 0, atime: 0, mtime: 0 })
  })

  it('keeps no ls line from the server', async () => {
    const sftp = fakeSftp([[{ filename: 'a', longname: 'x'.repeat(10_000), attrs: {} } as unknown as FileEntry], 'eof'])
    const result = await run(sftp, 100)
    expect(result.entries[0]?.longname).toBe('')
  })
})
