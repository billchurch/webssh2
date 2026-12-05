/**
 * Directory listing with bounds. ssh2's readdir(path) reads until the
 * server says end-of-directory, holding every entry, so a server that
 * never ends a listing (or sends huge names) makes the gateway hold it all.
 * This reads batch by batch and stops at `maxEntries` entries looked at,
 * `maxBytes` of reply kept, the deadline, or when the process-wide budget
 * refuses room, closing the handle in every case.
 *
 * An entry is counted at what it weighs in the reply: its name, and its
 * full path (the directory's path plus the name), both as JSON, plus a fixed
 * cost for the other fields. A long directory path therefore stops a
 * listing sooner, since every entry repeats it.
 *
 * An entry whose name is longer than `maxNameLength` is dropped and
 * counted, not cut: no file system in use allows such a name, so it is not
 * a file anyone can open, and a cut name would point at a different (or no)
 * file. Only the name and the numeric attributes the listing shows (mode,
 * uid, gid, size, atime, mtime) are kept, copied into a fresh object: ssh2's
 * attributes object carries extended attributes as buffers sliced from the
 * reply packet, so keeping it would pin up to a whole packet per entry.
 * ssh2's `longname` (the server's `ls -l` line) is never used and is not kept.
 *
 * @module services/sftp/bounded-readdir
 */

import type { Attributes, FileEntry, SFTPWrapper } from 'ssh2'

/** SFTP status code for end of file / directory */
const STATUS_EOF = 1
/** What one kept entry costs besides its name and path: the other fields as JSON */
export const ENTRY_OVERHEAD_BYTES = 256

export type BoundedReaddirSftp = Pick<SFTPWrapper, 'opendir' | 'readdir' | 'close'>

/** Room in the process-wide budget for the entries kept */
export interface ListingBudget {
  grow(bytes: number): boolean
}

export interface BoundedReaddirOptions {
  /** Entries looked at, kept or dropped */
  readonly maxEntries: number
  /** Bytes of reply kept: names and paths as JSON plus a fixed cost per entry */
  readonly maxBytes: number
  /** Longest name kept, in characters */
  readonly maxNameLength: number
  /** Stop asking for more after this time (ms since epoch) */
  readonly deadline: number
  readonly budget?: ListingBudget
  readonly now?: () => number
}

/** What a bounded listing read */
export interface BoundedListing {
  readonly entries: FileEntry[]
  /** True when the listing stopped before the end of the directory */
  readonly truncated: boolean
  /** Entries dropped because their name was longer than the limit */
  readonly omitted: number
  /** Bytes the kept entries were counted at */
  readonly bytes: number
}

export class ListingBusyError extends Error {
  constructor() {
    super('Server busy: directory listing limit reached')
    this.name = 'ListingBusyError'
  }
}

function isEof(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    Reflect.get(error, 'code') === STATUS_EOF
  )
}

/** A numeric attribute as a plain number; 0 when the server left it out */
function numericField(source: Attributes, key: keyof Attributes): number {
  const value: unknown = Reflect.get(source, key)
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0
  }
  return typeof value === 'bigint' ? Number(value) : 0
}

/**
 * The attributes a listing uses, copied into a fresh object, so nothing
 * from ssh2's attributes (extended data, buffers into the packet) is kept.
 * Pure function.
 */
export function listingAttributes(source: Attributes): Attributes {
  return {
    mode: numericField(source, 'mode'),
    uid: numericField(source, 'uid'),
    gid: numericField(source, 'gid'),
    size: numericField(source, 'size'),
    atime: numericField(source, 'atime'),
    mtime: numericField(source, 'mtime')
  }
}

/** Bytes a string takes in a JSON reply, quotes and escapes included. Pure function. */
export function jsonStringBytes(value: string): number {
  return Buffer.byteLength(JSON.stringify(value))
}

/**
 * What keeping an entry costs in the reply: its name, its path (the
 * directory's path, a slash and the name) and the other fields. Pure function.
 */
export function entryCost(filename: string, directoryPathBytes: number): number {
  const name = jsonStringBytes(filename)
  return name + directoryPathBytes + name + ENTRY_OVERHEAD_BYTES
}

interface ListingState {
  readonly entries: FileEntry[]
  /** The directory's path as JSON, repeated in every entry's path */
  readonly directoryPathBytes: number
  looked: number
  omitted: number
  bytes: number
}

type BatchOutcome = 'more' | 'full' | 'busy'

/** Keep what fits of one batch. Pure apart from the budget it asks. */
function takeBatch(list: FileEntry[], state: ListingState, options: BoundedReaddirOptions): BatchOutcome {
  for (const entry of list) {
    if (state.looked >= options.maxEntries) {
      return 'full'
    }
    state.looked++
    if (entry.filename.length > options.maxNameLength) {
      state.omitted++
      continue
    }
    const cost = entryCost(entry.filename, state.directoryPathBytes)
    if (state.bytes + cost > options.maxBytes) {
      return 'full'
    }
    if (options.budget !== undefined && !options.budget.grow(cost)) {
      return 'busy'
    }
    state.bytes += cost
    state.entries.push({ filename: entry.filename, longname: '', attrs: listingAttributes(entry.attrs) })
  }
  return state.looked >= options.maxEntries ? 'full' : 'more'
}

/**
 * List `path` within the bounds. Calls back with what was read (a listing
 * stopped at a bound is returned as it stands, flagged truncated), or with
 * the error that stopped it (ListingBusyError when the budget refused room).
 */
export function readDirectoryBounded(
  sftp: BoundedReaddirSftp,
  path: string,
  options: BoundedReaddirOptions,
  callback: (error: Error | undefined, listing: BoundedListing) => void
): void {
  const now = options.now ?? Date.now
  const state: ListingState = {
    entries: [],
    directoryPathBytes: jsonStringBytes(path),
    looked: 0,
    omitted: 0,
    bytes: 0
  }
  const finish = (handle: Buffer, error: Error | undefined, truncated: boolean): void => {
    sftp.close(handle, () => {
      callback(error, { entries: state.entries, truncated, omitted: state.omitted, bytes: state.bytes })
    })
  }

  const readMore = (handle: Buffer): void => {
    sftp.readdir(handle, (error: Error | undefined, list: FileEntry[] | false) => {
      if (error !== undefined && !isEof(error)) {
        finish(handle, error, false)
        return
      }
      if (error !== undefined || list === false) {
        finish(handle, undefined, false)
        return
      }
      const outcome = takeBatch(list, state, options)
      if (outcome === 'busy') {
        finish(handle, new ListingBusyError(), true)
        return
      }
      if (outcome === 'full' || now() >= options.deadline) {
        finish(handle, undefined, true)
        return
      }
      readMore(handle)
    })
  }

  sftp.opendir(path, (error, handle) => {
    if (error !== undefined) {
      callback(error, { entries: [], truncated: false, omitted: 0, bytes: 0 })
      return
    }
    readMore(handle)
  })
}
