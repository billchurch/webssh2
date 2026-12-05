// app/middleware/ephemeral-session-store.ts
// Session store that mirrors MemoryStore without triggering production warnings.
//
// Sessions are kept in two bounded pools (see session-store-policy.ts):
// established sessions (an SSH login succeeded with them) and provisional
// ones (everything else). Each pool evicts only its own least recently saved
// entries, so a flood of provisional sessions can't push out an established
// one, and provisional sessions expire after a few minutes.

import session, { type SessionData } from 'express-session'
import { deserialize, serialize } from 'node:v8'
import { createNamespacedDebug } from '../logger.js'
import { ShareTracker } from './session-share-tracker.js'
import {
  clientLimitsFor,
  isPoolOverLimit,
  networkLimitsFor,
  placeSession,
  poolLimitsFor,
  resolveSessionStoreLimits,
  type PoolLimits,
  type SessionStoreLimits,
  type SessionTier,
} from './session-store-policy.js'

const debug = createNamespacedDebug('middleware:session-store')

interface StoredSession {
  readonly payload: string
  /** Absolute expiry (ms since epoch), or null when it has no lifetime. */
  readonly expiresAt: number | null
  /** Serialised size in bytes */
  readonly bytes: number
  /** Client address that logged in with the session (established only) */
  readonly client: string | null
  /** That address's network */
  readonly network: string | null
}

export interface EphemeralSessionStoreOptions {
  readonly cleanupIntervalMs?: number
  /**
   * Max established sessions before the least recently saved one is
   * evicted. Shorthand for `limits.maxEstablishedSessions`.
   */
  readonly maxSessions?: number
  /** Pool, size and lifetime limits; unset ones use the defaults */
  readonly limits?: Partial<SessionStoreLimits>
  /** Clock (ms since epoch), injectable for deterministic tests. */
  readonly now?: () => number
}

const hasSetImmediate = typeof setImmediate === 'function'

const schedule = <T extends readonly unknown[]>(fn: (...args: T) => void, ...args: T): void => {
  if (hasSetImmediate) {
    setImmediate(() => {
      fn(...args)
    })
    return
  }

  process.nextTick(() => {
    fn(...args)
  })
}

const parseSession = (serialized: string): SessionData => JSON.parse(serialized) as SessionData

// Sessions are stored as JSON, so `cookie.expires` may be a Date (fresh from
// express-session) or an ISO string (round-tripped). Prefer it over maxAge:
// it is the absolute expiry, while maxAge is relative to "now".
const toTimestamp = (value: unknown): number | null => {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isFinite(time) ? time : null
  }
  if (typeof value === 'string') {
    const time = Date.parse(value)
    return Number.isFinite(time) ? time : null
  }
  return null
}

const computeExpiration = (sessionCookie: session.Cookie | undefined, now: number): number | null => {
  if (sessionCookie === undefined) {
    return null
  }

  const expires = toTimestamp(sessionCookie.expires)
  if (expires !== null) {
    return expires
  }

  if (typeof sessionCookie.maxAge === 'number' && sessionCookie.maxAge > 0) {
    return now + sessionCookie.maxAge
  }

  return null
}

const isExpired = (record: StoredSession, now: number): boolean =>
  record.expiresAt !== null && record.expiresAt <= now

const cloneValue = <T>(value: T): T => {
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone<T>(value)
  }

  const serialized = serialize(value)
  return deserialize(serialized) as T
}

const cloneSession = (data: SessionData): SessionData => cloneValue(data)

type SessionsCallback = (
  error: unknown,
  sessions?: SessionData[] | Record<string, SessionData> | null
) => void

/**
 * One tier's sessions. Map iteration order is insertion order; every write
 * re-inserts its key, so the first key is always the least recently saved.
 * A client address and its network each have a share; one over its share
 * loses its own sessions, never anyone else's.
 */
class SessionPool {
  private readonly records = new Map<string, StoredSession>()
  private totalBytes = 0
  private readonly clientShares: ShareTracker | null
  private readonly networkShares: ShareTracker | null

  constructor(
    private readonly limits: PoolLimits,
    clientLimits: PoolLimits | null = null,
    networkLimits: PoolLimits | null = null
  ) {
    this.clientShares = clientLimits === null ? null : new ShareTracker(clientLimits)
    this.networkShares = networkLimits === null ? null : new ShareTracker(networkLimits)
  }

  get size(): number {
    return this.records.size
  }

  get bytes(): number {
    return this.totalBytes
  }

  get(sessionId: string): StoredSession | undefined {
    return this.records.get(sessionId)
  }

  delete(sessionId: string): void {
    const record = this.records.get(sessionId)
    if (record === undefined) {
      return
    }
    this.records.delete(sessionId)
    this.totalBytes -= record.bytes
    this.clientShares?.forget(record.client, sessionId, record.bytes)
    this.networkShares?.forget(record.network, sessionId, record.bytes)
  }

  put(sessionId: string, record: StoredSession): void {
    this.delete(sessionId)
    this.records.set(sessionId, record)
    this.totalBytes += record.bytes
    this.clientShares?.note(record.client, sessionId, record.bytes)
    this.networkShares?.note(record.network, sessionId, record.bytes)
    this.evictShareOverLimit(this.clientShares, record.client)
    this.evictShareOverLimit(this.networkShares, record.network)
    this.evictOverLimit()
  }

  private evictShareOverLimit(shares: ShareTracker | null, key: string | null): void {
    let oldest = shares?.oldestOverLimit(key)
    while (oldest !== undefined) {
      this.delete(oldest)
      oldest = shares?.oldestOverLimit(key)
    }
  }

  entries(): IterableIterator<[string, StoredSession]> {
    return this.records.entries()
  }

  removeExpired(now: number): void {
    for (const [sessionId, record] of this.records.entries()) {
      if (isExpired(record, now)) {
        this.delete(sessionId)
      }
    }
  }

  clear(): void {
    this.records.clear()
    this.clientShares?.clear()
    this.networkShares?.clear()
    this.totalBytes = 0
  }

  private evictOverLimit(): void {
    while (isPoolOverLimit(this.records.size, this.totalBytes, this.limits)) {
      const oldest = this.records.keys().next().value
      if (oldest === undefined) {
        return
      }
      this.delete(oldest)
    }
  }
}

export class EphemeralSessionStore extends session.Store {
  private readonly pools: Readonly<Record<SessionTier, SessionPool>>
  private readonly limits: SessionStoreLimits
  private readonly now: () => number

  constructor(options: EphemeralSessionStoreOptions = {}) {
    super()

    this.limits = resolveSessionStoreLimits({
      ...options.limits,
      ...(options.maxSessions === undefined ? {} : { maxEstablishedSessions: options.maxSessions }),
    })
    this.pools = {
      established: new SessionPool(
        poolLimitsFor('established', this.limits),
        clientLimitsFor('established', this.limits),
        networkLimitsFor('established', this.limits)
      ),
      provisional: new SessionPool(poolLimitsFor('provisional', this.limits)),
    }
    this.now = options.now ?? Date.now

    const cleanupIntervalMs = options.cleanupIntervalMs ?? 60_000
    if (cleanupIntervalMs > 0) {
      const timer = setInterval(() => this.removeExpiredSessions(), cleanupIntervalMs)
      if (typeof timer.unref === 'function') {
        timer.unref()
      }
    }
  }

  /** Number of stored sessions and their total size, per tier */
  stats(): Record<SessionTier, { count: number; bytes: number }> {
    return {
      established: { count: this.pools.established.size, bytes: this.pools.established.bytes },
      provisional: { count: this.pools.provisional.size, bytes: this.pools.provisional.bytes },
    }
  }

  override get(
    sessionId: string,
    callback: (error: unknown, session?: SessionData | null) => void
  ): void {
    const record = this.findRecord(sessionId)

    if (record === undefined) {
      schedule(callback, undefined, undefined)
      return
    }

    if (isExpired(record, this.now())) {
      this.deleteEverywhere(sessionId)
      schedule(callback, undefined, undefined)
      return
    }

    schedule(callback, undefined, parseSession(record.payload))
  }

  override set(
    sessionId: string,
    sessionData: SessionData,
    callback?: (error?: unknown) => void
  ): void {
    const stored = cloneSession(sessionData)
    this.store(sessionId, stored, JSON.stringify(stored), sessionData.cookie)
    if (callback !== undefined) {
      schedule(callback, undefined)
    }
  }

  override destroy(sessionId: string, callback?: (error?: unknown) => void): void {
    this.deleteEverywhere(sessionId)
    if (callback !== undefined) {
      schedule(callback, undefined)
    }
  }

  override clear(callback?: (error?: unknown) => void): void {
    this.pools.established.clear()
    this.pools.provisional.clear()
    if (callback !== undefined) {
      schedule(callback, undefined)
    }
  }

  override length(callback: (error: unknown, length?: number) => void): void {
    const activeSessions = this.collectActiveSessions()
    schedule(callback, undefined, activeSessions.length)
  }

  override all(callback: SessionsCallback): void {
    const activeSessions = this.collectActiveSessions()
    const sessions = activeSessions.map(({ data }) => data)

    schedule(callback, undefined, sessions)
  }

  override touch(
    sessionId: string,
    sessionData: SessionData,
    callback?: () => void
  ): void {
    const record = this.findRecord(sessionId)
    if (record !== undefined) {
      const stored = parseSession(record.payload)
      stored.cookie = sessionData.cookie
      this.store(sessionId, stored, JSON.stringify(stored), sessionData.cookie)
    }

    if (callback !== undefined) {
      schedule(callback)
    }
  }

  // Place a session in its tier's pool, or drop it when it is too large to
  // keep. Dropping logs the session out, which only affects its own holder.
  private store(
    sessionId: string,
    data: SessionData,
    payload: string,
    cookie: session.Cookie | undefined
  ): void {
    const now = this.now()
    const placement = placeSession(
      {
        data,
        bytes: Buffer.byteLength(payload, 'utf8'),
        cookieExpiresAt: computeExpiration(cookie, now),
        now,
      },
      this.limits
    )

    this.deleteEverywhere(sessionId)
    if (!placement.ok) {
      debug(
        'Session not stored: %d bytes exceeds the %d byte limit',
        placement.error.bytes,
        placement.error.limit
      )
      return
    }

    const { tier, expiresAt, bytes, client, network } = placement.value
    this.poolFor(tier).put(sessionId, { payload, expiresAt, bytes, client, network })
  }

  private poolFor(tier: SessionTier): SessionPool {
    return tier === 'established' ? this.pools.established : this.pools.provisional
  }

  private findRecord(sessionId: string): StoredSession | undefined {
    return this.pools.established.get(sessionId) ?? this.pools.provisional.get(sessionId)
  }

  private deleteEverywhere(sessionId: string): void {
    this.pools.established.delete(sessionId)
    this.pools.provisional.delete(sessionId)
  }

  private collectActiveSessions(): Array<{ sessionId: string; data: SessionData }> {
    this.removeExpiredSessions()
    const activeSessions: Array<{ sessionId: string; data: SessionData }> = []
    for (const pool of [this.pools.established, this.pools.provisional]) {
      for (const [sessionId, record] of pool.entries()) {
        activeSessions.push({ sessionId, data: parseSession(record.payload) })
      }
    }
    return activeSessions
  }

  private removeExpiredSessions(): void {
    const now = this.now()
    this.pools.established.removeExpired(now)
    this.pools.provisional.removeExpired(now)
  }
}

export const createEphemeralSessionStore = (
  options: EphemeralSessionStoreOptions = {}
): EphemeralSessionStore => new EphemeralSessionStore(options)
