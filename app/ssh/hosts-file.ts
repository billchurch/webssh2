// app/ssh/hosts-file.ts
// Answers names from the hosts file before any DNS query, as nsswitch's
// "files dns" order does. c-ares does not read the hosts file, so without
// this a dotted name that only the hosts file knows would fail whenever
// DNS answers SERVFAIL or not at all.

import { promises as fs } from 'node:fs'
import { isIP } from 'node:net'
import { createNamespacedDebug } from '../logger.js'

const debug = createNamespacedDebug('ssh:hosts-file')

export const DEFAULT_HOSTS_FILE = '/etc/hosts'

/** The file is checked for changes at most this often. */
const RECHECK_INTERVAL_MS = 1000

/** Longest hosts file read; anything beyond is ignored. */
const MAX_HOSTS_FILE_BYTES = 1024 * 1024

export type HostsTable = ReadonlyMap<string, readonly string[]>

/** Lower case, without a trailing dot. */
export function normalizeHostName(name: string): string {
  return name.trim().toLowerCase().replace(/\.$/, '')
}

/**
 * Parse a hosts file: `address name [aliases...]` per line, `#` comments.
 * Names are matched without case; one name may have several addresses
 * (IPv4 and IPv6), kept in file order without duplicates.
 * @pure
 */
export function parseHostsFile(text: string): HostsTable {
  const table = new Map<string, string[]>()
  for (const line of text.split('\n')) {
    const [address, ...names] = (line.split('#')[0] ?? '').trim().split(/\s+/)
    if (address === undefined || isIP(address) === 0) {
      continue
    }
    for (const raw of names) {
      const name = normalizeHostName(raw)
      if (name === '') {
        continue
      }
      const list = table.get(name) ?? []
      if (!list.includes(address)) {
        list.push(address)
      }
      table.set(name, list)
    }
  }
  return table
}

export interface HostsFileDeps {
  readonly path?: string
  readonly now?: () => number
}

type HostsAnswer = readonly string[] | undefined

/**
 * Look a name up in the hosts file; undefined when it is not there. Answers
 * at once from the cache, and returns a promise only while the file is
 * being read again.
 */
export type HostsFileLookup = (hostname: string) => HostsAnswer | Promise<HostsAnswer>

/**
 * A hosts file lookup with a cache. The file is read again when its
 * modification time or size changes, checked at most once a second. A file
 * that cannot be read counts as empty.
 */
export function createHostsFileLookup(deps: HostsFileDeps = {}): HostsFileLookup {
  const path = deps.path ?? DEFAULT_HOSTS_FILE
  const now = deps.now ?? Date.now
  let table: HostsTable = new Map()
  let version = ''
  let checkedAt = Number.NEGATIVE_INFINITY
  let refreshing: Promise<void> | undefined

  const refresh = async (): Promise<void> => {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- operator- or test-chosen hosts file path, not request input
      const stat = await fs.stat(path)
      const next = `${stat.mtimeMs}:${stat.size}`
      if (next === version) {
        return
      }
      if (stat.size > MAX_HOSTS_FILE_BYTES) {
        debug('Hosts file %s is too large; ignoring it', path)
        table = new Map()
        version = next
        return
      }
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- same path as above
      table = parseHostsFile(await fs.readFile(path, 'utf8'))
      version = next
    } catch (error) {
      debug('Cannot read hosts file %s: %O', path, error)
      table = new Map()
      version = ''
    }
  }

  return (hostname) => {
    if (now() - checkedAt >= RECHECK_INTERVAL_MS) {
      checkedAt = now()
      refreshing = refresh().finally(() => {
        refreshing = undefined
      })
    }
    const name = normalizeHostName(hostname)
    if (refreshing !== undefined) {
      return refreshing.then(() => table.get(name))
    }
    return table.get(name)
  }
}
