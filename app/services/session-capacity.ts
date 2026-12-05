/**
 * How many logged-in sessions (SSH or telnet) the gateway runs at once.
 *
 * A session costs memory the budgets cannot see until it is there: a server
 * may fill its channel window (2 MiB, fixed in ssh2) the moment the shell
 * opens, and the kernel buffers what the browser has not read yet. Hundreds
 * of sessions doing that in the same second outrun any shedding. So each
 * session holds a slot from its login until its socket closes, and a login
 * is refused ("Server busy") while every slot is taken.
 *
 * One client address may hold at most `ssh.maxSessionsPerClient` of them
 * (by default max(8, ceil(slots / 8))), resolved and exempted like the
 * per-address socket cap. A slot is taken only once a login has
 * succeeded, so a login that fails or never completes holds none. No
 * session is ever closed to make room.
 *
 * The number of slots is `ssh.maxSessions` when set; otherwise it is
 * derived from the memory limit (the cgroup limit, else the machine's
 * memory): SESSION_CAPACITY.MEMORY_PERCENT of it divided by
 * `ssh.sessionReserveBytes`, what one session may hold at worst.
 *
 * @module services/session-capacity
 */

import type { Config } from '../types/config.js'
import type { Result } from '../types/result.js'
import { err, ok } from '../utils/result.js'
import { CONNECTION_LIMITS, SESSION_CAPACITY } from '../constants/core.js'

/** The reserve per session from config, with its default */
export function resolveSessionReserveBytes(config: { readonly ssh?: Partial<Config['ssh']> | undefined }): number {
  return config.ssh?.sessionReserveBytes ?? SESSION_CAPACITY.RESERVE_BYTES
}

/**
 * Sessions the gateway runs at once: `ssh.maxSessions` when it is set above
 * 0, else the share of `memoryLimitBytes` sessions may use divided by the
 * reserve per session (at least 1). Pure function.
 */
export function resolveSessionCapacity(
  config: { readonly ssh?: Partial<Config['ssh']> | undefined },
  memoryLimitBytes: number
): number {
  const configured = config.ssh?.maxSessions ?? 0
  if (configured > 0) {
    return configured
  }
  const share = (memoryLimitBytes * SESSION_CAPACITY.MEMORY_PERCENT) / 100
  return Math.max(1, Math.floor(share / resolveSessionReserveBytes(config)))
}

/**
 * Sessions one client address may hold: `ssh.maxSessionsPerClient` when
 * set above 0, else max(8, ceil(capacity / 8)). Pure function.
 */
export function resolveSessionsPerClient(
  config: { readonly ssh?: Partial<Config['ssh']> | undefined },
  capacity: number
): number {
  const configured = config.ssh?.maxSessionsPerClient ?? 0
  if (configured > 0) {
    return configured
  }
  return Math.max(SESSION_CAPACITY.MIN_PER_CLIENT, Math.ceil(capacity / SESSION_CAPACITY.PER_CLIENT_DIVISOR))
}

/** Why a login gets no session slot; also the `limit` field of its log record */
export type SessionRefusal = 'sessions' | 'sessions_per_client'

/** Counts events and says when one record of them is due (once per interval) */
class IntervalCounter {
  private since = 0
  private lastAt: number | null = null

  constructor(private readonly intervalMs: number) {}

  note(now: number): number | null {
    this.since++
    if (this.lastAt !== null && now - this.lastAt < this.intervalMs) {
      return null
    }
    const count = this.since
    this.since = 0
    this.lastAt = now
    return count
  }
}

/** Slots for logged-in sessions, in total and per client address */
export class SessionSlots {
  private held = 0
  private readonly perClient = new Map<string, number>()
  private readonly refusals: ReadonlyMap<SessionRefusal, IntervalCounter>

  constructor(
    readonly capacity: number,
    readonly perClientCapacity: number = capacity,
    logIntervalMs: number = CONNECTION_LIMITS.REFUSAL_LOG_INTERVAL_MS
  ) {
    this.refusals = new Map<SessionRefusal, IntervalCounter>([
      ['sessions', new IntervalCounter(logIntervalMs)],
      ['sessions_per_client', new IntervalCounter(logIntervalMs)]
    ])
  }

  /**
   * Count a refused login. Returns the number of this kind refused since
   * the last record when one is due (at most once per interval), else null.
   */
  noteRefused(refusal: SessionRefusal, now: number): number | null {
    return this.refusals.get(refusal)?.note(now) ?? null
  }

  /**
   * Whether client `key` could take a slot now. `perClient` false skips the
   * per-client cap (a peer that looks like a proxy, untrusted).
   */
  check(key: string, perClient = true): Result<void, SessionRefusal> {
    if (this.held >= this.capacity) {
      return err('sessions')
    }
    if (perClient && (this.perClient.get(key) ?? 0) >= this.perClientCapacity) {
      return err('sessions_per_client')
    }
    return ok(undefined)
  }

  /** Take a slot for client `key`; the returned function gives it back (once) */
  acquire(key: string, perClient = true): Result<() => void, SessionRefusal> {
    const decision = this.check(key, perClient)
    if (!decision.ok) {
      return decision
    }
    this.held++
    this.perClient.set(key, (this.perClient.get(key) ?? 0) + 1)
    let released = false
    return ok(() => {
      if (released) {
        return
      }
      released = true
      this.held = Math.max(0, this.held - 1)
      const left = (this.perClient.get(key) ?? 1) - 1
      if (left <= 0) {
        this.perClient.delete(key)
      } else {
        this.perClient.set(key, left)
      }
    })
  }

  /** Slots taken now */
  inUse(): number {
    return this.held
  }

  /** Slots client `key` holds */
  heldBy(key: string): number {
    return this.perClient.get(key) ?? 0
  }
}
