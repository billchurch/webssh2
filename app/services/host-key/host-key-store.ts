// app/services/host-key/host-key-store.ts
// SQLite-backed read-only host key store

import Database, { type Database as BetterSqlite3Database } from 'better-sqlite3'
import fs from 'node:fs'
import {
  decideHostKey,
  hostKeyType,
  normalizeHostName,
  type HostKeyMismatchReason,
} from './host-key-decision.js'

/**
 * Result of looking up a host key
 */
export interface HostKeyLookupResult {
  status: 'trusted' | 'mismatch' | 'unknown'
  storedKey?: string
  /** The stored key's algorithm, when a stored key is reported */
  storedAlgorithm?: string
  /** Why the key is a mismatch (only with status "mismatch") */
  reason?: HostKeyMismatchReason
}

/**
 * Every key for one host:port. Host names are compared without case, IPv6
 * brackets or a trailing dot; the SQL expression and normalizeHostName()
 * must agree.
 */
const SELECT_HOST_KEYS_SQL =
  'SELECT host, port, algorithm, key, added_at, comment FROM host_keys ' +
  "WHERE lower(rtrim(ltrim(host, '['), '].')) = ? AND port = ? " +
  'ORDER BY added_at, algorithm'

/**
 * A stored host key record
 */
export interface StoredHostKey {
  host: string
  port: number
  algorithm: string
  key: string
  addedAt: string
  comment: string | null
}

/**
 * SQLite-backed host key store (read-only).
 *
 * Opens the database in read-only mode. If the file does not exist,
 * the store operates in a degraded mode where all lookups return "unknown".
 */
export class HostKeyStore {
  private db: BetterSqlite3Database | null = null

  constructor(dbPath: string) {
    if (fs.existsSync(dbPath)) {
      this.db = new Database(dbPath, { readonly: true })
    }
  }

  /**
   * Whether the database is currently open
   */
  isOpen(): boolean {
    return this.db !== null
  }

  /**
   * Look up a host key in the store.
   *
   * The decision is per host:port, not per algorithm. When presentedKey is
   * provided:
   *   - "trusted"  if a stored key of the presented type has the same data
   *   - "mismatch" if any key is stored for the host:port but none matches,
   *                also when none of the presented type is stored
   *                (reason "type-not-stored")
   *   - "unknown"  if no key at all is stored for the host:port
   *
   * When presentedKey is omitted, returns the stored key of that type if
   * present ("trusted") or "unknown" if there is none.
   */
  lookup(
    host: string,
    port: number,
    algorithm: string,
    presentedKey?: string
  ): HostKeyLookupResult {
    const stored = this.getAll(host, port)

    if (presentedKey === undefined) {
      const entry = stored.find(row => hostKeyType(row.algorithm) === hostKeyType(algorithm))
      return entry === undefined
        ? { status: 'unknown' }
        : { status: 'trusted', storedKey: entry.key, storedAlgorithm: entry.algorithm }
    }

    const decision = decideHostKey(stored, algorithm, presentedKey)
    switch (decision.status) {
      case 'unknown':
        return { status: 'unknown' }
      case 'trusted':
        return {
          status: 'trusted',
          storedKey: decision.storedKey,
          storedAlgorithm: decision.storedAlgorithm,
        }
      case 'mismatch':
        return {
          status: 'mismatch',
          storedKey: decision.storedKey,
          storedAlgorithm: decision.storedAlgorithm,
          reason: decision.reason,
        }
      default: {
        const exhaustive: never = decision
        return exhaustive
      }
    }
  }

  /**
   * Get all stored keys for a given host and port. Host names match without
   * case, IPv6 brackets or a trailing dot.
   */
  getAll(host: string, port: number): StoredHostKey[] {
    if (this.db === null) {
      return []
    }

    const rows = this.db
      .prepare(SELECT_HOST_KEYS_SQL)
      .all(normalizeHostName(host), port) as Array<{
        host: string
        port: number
        algorithm: string
        key: string
        added_at: string
        comment: string | null
      }>

    return rows.map(row => ({
      host: row.host,
      port: row.port,
      algorithm: row.algorithm,
      key: row.key,
      addedAt: row.added_at,
      comment: row.comment,
    }))
  }

  /**
   * Close the database connection. Safe to call multiple times.
   */
  close(): void {
    if (this.db !== null) {
      this.db.close()
      this.db = null
    }
  }
}
