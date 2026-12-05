// app/middleware/session-share-tracker.ts
// One kind of share within a session pool (per client address, per
// network), for the in-memory session store.

import { isPoolOverLimit, type PoolLimits } from './session-store-policy.js'

/**
 * One kind of share within a pool (per client address, per network): each
 * key's session ids, least recently saved first, and their size.
 */
export class ShareTracker {
  private readonly shares = new Map<string, { ids: Set<string>; bytes: number }>()

  constructor(readonly limits: PoolLimits) {}

  note(key: string | null, sessionId: string, bytes: number): void {
    if (key === null) {
      return
    }
    const entry = this.shares.get(key) ?? { ids: new Set<string>(), bytes: 0 }
    entry.ids.add(sessionId)
    entry.bytes += bytes
    this.shares.set(key, entry)
  }

  forget(key: string | null, sessionId: string, bytes: number): void {
    if (key === null) {
      return
    }
    const entry = this.shares.get(key)
    if (entry?.ids.delete(sessionId) !== true) {
      return
    }
    entry.bytes -= bytes
    if (entry.ids.size === 0) {
      this.shares.delete(key)
    }
  }

  /** The key's least recently saved session while it is over its share */
  oldestOverLimit(key: string | null): string | undefined {
    if (key === null) {
      return undefined
    }
    const entry = this.shares.get(key)
    if (entry === undefined || !isPoolOverLimit(entry.ids.size, entry.bytes, this.limits)) {
      return undefined
    }
    return entry.ids.values().next().value
  }

  clear(): void {
    this.shares.clear()
  }
}
