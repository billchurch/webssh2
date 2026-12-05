/**
 * Process-wide memory budgets.
 *
 * Every per-socket limit can be multiplied by opening more sockets, so the
 * gateway also keeps a total for each kind of memory that a remote party
 * controls:
 *
 * - `execOutput`: output held in the gateway before it is sent: exec output
 *   being collected, shell-backend command output, and SFTP download
 *   read-ahead (reads in flight plus chunks waiting to be sent);
 * - `queuedInput`: terminal input waiting for a peer to read it;
 * - `queuedOutput`: output queued for browsers that have not fetched it.
 *
 * Each holder (a socket, an exec, a download) reports how many bytes it
 * holds. When a request would take a budget over its limit, holders that
 * hold more than the requester would are evicted, largest first (their work
 * is ended); if that is not enough, the request is refused. A holder that
 * keeps little is never evicted to make room for one that wants much.
 *
 * @module services/resource-budget
 */

import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import type { Config } from '../types/config.js'
import { STREAM_LIMITS } from '../constants/core.js'

/** One holder's usage, as the eviction plan sees it */
export interface BudgetUsage {
  readonly id: number
  readonly bytes: number
  /** False for holders whose memory eviction cannot free */
  readonly evictable: boolean
  /**
   * Who the holder works for (a client address). Holders of one owner are
   * weighed together, so many small holders cannot outweigh one honest
   * larger one. A holder with no owner is its own.
   */
  readonly owner?: string | undefined
}

export interface BudgetExhausted {
  readonly budget: string
  readonly limit: number
  readonly total: number
  readonly incoming: number
}

const ownerOf = (usage: BudgetUsage): string => usage.owner ?? `#${usage.id}`

interface OwnerGroup {
  readonly owner: string
  readonly bytes: number
  /** Evictable holders, largest first */
  readonly holders: readonly BudgetUsage[]
}

/** Usage grouped by owner, largest owner first. Pure function. */
export function groupByOwner(usages: readonly BudgetUsage[]): OwnerGroup[] {
  const groups = new Map<string, { bytes: number; holders: BudgetUsage[] }>()
  for (const usage of usages) {
    const key = ownerOf(usage)
    const group = groups.get(key) ?? { bytes: 0, holders: [] }
    group.bytes += usage.bytes
    if (usage.evictable && usage.bytes > 0) {
      group.holders.push(usage)
    }
    groups.set(key, group)
  }
  return [...groups.entries()]
    .map(([owner, group]) => ({
      owner,
      bytes: group.bytes,
      holders: group.holders.toSorted((a, b) => b.bytes - a.bytes)
    }))
    .sort((a, b) => b.bytes - a.bytes)
}

/** Take victims from `candidates` in order until `total + incoming` fits */
function takeUntilFits(
  candidates: readonly BudgetUsage[],
  state: { total: number; readonly victims: number[] },
  incoming: number,
  limit: number
): boolean {
  for (const candidate of candidates) {
    if (state.total + incoming <= limit) {
      return true
    }
    state.victims.push(candidate.id)
    state.total -= candidate.bytes
  }
  return state.total + incoming <= limit
}

/**
 * Plan how to fit `incoming` more bytes for `requesterId` into `limit`, as
 * the holders to evict, in order:
 *
 * 1. the requester's owner's own other holders, largest first: a client
 *    competing with itself makes room from what it already holds;
 * 2. then the holders of owners that hold more in total than the
 *    requester's owner would after the request, largest owner first.
 *
 * The requester is never a victim, nor is a holder that cannot be evicted.
 * Errs when every candidate is still not enough. Pure function.
 */
export function planBudgetAdmission(
  usages: readonly BudgetUsage[],
  requesterId: number | null,
  incoming: number,
  limit: number
): Result<readonly number[], { readonly total: number }> {
  let total = 0
  for (const usage of usages) {
    total += usage.bytes
  }
  if (total + incoming <= limit) {
    return ok([])
  }
  const requester = usages.find((usage) => usage.id === requesterId)
  const requesterOwner = requester === undefined ? null : ownerOf(requester)
  const others = usages.filter((usage) => usage.id !== requesterId)
  const groups = groupByOwner(others)
  const own = groups.find((group) => group.owner === requesterOwner)
  const ownBytes = (own?.bytes ?? 0) + (requester?.bytes ?? 0)
  const state = { total, victims: [] as number[] }
  if (takeUntilFits(own?.holders ?? [], state, incoming, limit)) {
    return ok(state.victims)
  }
  const wanted = ownBytes + incoming
  const larger = groups
    .filter((group) => group.owner !== requesterOwner && group.bytes > wanted)
    .flatMap((group) => group.holders)
  if (takeUntilFits(larger, state, incoming, limit)) {
    return ok(state.victims)
  }
  return err({ total: state.total })
}

/**
 * Plan which holders to evict so the total fits the limit again: the
 * holders of the owner holding the most first, largest holder first.
 * Pure function.
 */
export function planBudgetEnforcement(
  usages: readonly BudgetUsage[],
  limit: number
): readonly number[] {
  let total = 0
  for (const usage of usages) {
    total += usage.bytes
  }
  const state = { total, victims: [] as number[] }
  takeUntilFits(
    groupByOwner(usages).flatMap((group) => group.holders),
    state,
    0,
    limit
  )
  return state.victims
}

/** What a budget needs from a holder */
export interface BudgetHolder {
  /** Re-measure the bytes held, when the holder measures rather than counts */
  readonly measure?: () => number
  /** Who the holder works for; see BudgetUsage.owner */
  readonly owner?: string | undefined
  /** The SSH connection (its ssh2 Client) the holder works for, if any */
  readonly tag?: object | undefined
  /**
   * End the holder's work; its usage is released by the budget. Left out
   * for holders whose memory stays allocated whatever they do (SFTP reads
   * already sent): those are never evicted, and are refused instead.
   */
  readonly evict?: () => void
}

/** A holder's place in a budget */
export interface BudgetHandle {
  /** Bytes this holder is counted for */
  bytes(): number
  /** Record the bytes held now, with no admission check */
  set(bytes: number): void
  /**
   * Ask for `incoming` more bytes. On success they are added to this
   * holder's count (holders that hold more may have been evicted first).
   */
  grow(incoming: number): Result<void, BudgetExhausted>
  /** Give back bytes */
  shrink(bytes: number): void
  /**
   * Ask whether `incoming` more bytes fit, evicting larger holders if needed,
   * without adding them (for holders that measure their usage).
   */
  admit(incoming: number): Result<void, BudgetExhausted>
  /** Leave the budget */
  release(): void
  /** True once evicted or released */
  isReleased(): boolean
}

interface Entry {
  readonly id: number
  readonly holder: BudgetHolder
  bytes: number
  released: boolean
}

/** One process-wide budget */
export class ResourceBudget {
  private readonly entries = new Map<number, Entry>()
  private nextId = 1
  private totalBytes = 0

  constructor(
    readonly name: string,
    readonly limit: number
  ) {}

  /** Bytes counted across all holders */
  total(): number {
    return this.totalBytes
  }

  /** Number of holders */
  holders(): number {
    return this.entries.size
  }

  open(holder: BudgetHolder): BudgetHandle {
    const entry: Entry = { id: this.nextId++, holder, bytes: 0, released: false }
    this.entries.set(entry.id, entry)
    return {
      bytes: () => entry.bytes,
      set: (bytes) => {
        this.setBytes(entry, bytes)
      },
      grow: (incoming) => {
        const admitted = this.admitFor(entry, incoming)
        if (admitted.ok) {
          this.setBytes(entry, entry.bytes + incoming)
        }
        return admitted
      },
      shrink: (bytes) => {
        this.setBytes(entry, entry.bytes - bytes)
      },
      admit: (incoming) => this.admitFor(entry, incoming),
      release: () => {
        this.remove(entry)
      },
      isReleased: () => entry.released
    }
  }

  /**
   * Re-measure every holder, then enforce. Holders that measure can grow
   * without reporting (a paused stream filling its buffer); a periodic
   * sweep catches them.
   */
  sweep(): void {
    this.refresh()
    this.enforce()
  }

  /** Bytes held by holders tagged with `tag` (an SSH connection's client) */
  bytesTagged(tag: object): number {
    let bytes = 0
    for (const entry of this.entries.values()) {
      if (entry.holder.tag === tag) {
        bytes += entry.bytes
      }
    }
    return bytes
  }

  /**
   * Evict the largest holders until the total fits the limit again. Used by
   * holders that measure what is already queued (output for browsers).
   */
  enforce(): void {
    if (this.totalBytes <= this.limit) {
      return
    }
    this.refresh()
    for (const id of planBudgetEnforcement(this.usages(), this.limit)) {
      this.evict(id)
    }
  }

  private admitFor(entry: Entry, incoming: number): Result<void, BudgetExhausted> {
    if (entry.released) {
      return err(this.exhausted(incoming))
    }
    if (this.totalBytes + incoming <= this.limit) {
      return ok(undefined)
    }
    this.refresh()
    const plan = planBudgetAdmission(this.usages(), entry.id, incoming, this.limit)
    if (!plan.ok) {
      return err(this.exhausted(incoming))
    }
    for (const id of plan.value) {
      this.evict(id)
    }
    return ok(undefined)
  }

  private exhausted(incoming: number): BudgetExhausted {
    return { budget: this.name, limit: this.limit, total: this.totalBytes, incoming }
  }

  private usages(): BudgetUsage[] {
    const usages: BudgetUsage[] = []
    for (const entry of this.entries.values()) {
      usages.push({
        id: entry.id,
        bytes: entry.bytes,
        evictable: entry.holder.evict !== undefined,
        owner: entry.holder.owner
      })
    }
    return usages
  }

  /** Counts can be stale for holders that measure; re-measure them all */
  private refresh(): void {
    for (const entry of this.entries.values()) {
      const measure = entry.holder.measure
      if (measure !== undefined) {
        this.setBytes(entry, safeMeasure(measure, entry.bytes))
      }
    }
  }

  private evict(id: number): void {
    const entry = this.entries.get(id)
    if (entry === undefined) {
      return
    }
    // Released first, so the holder's own cleanup cannot count it again
    this.remove(entry)
    try {
      entry.holder.evict?.()
    } catch {
      // An eviction that fails still frees the budget
    }
  }

  private setBytes(entry: Entry, bytes: number): void {
    if (entry.released) {
      return
    }
    const next = Math.max(0, bytes)
    this.totalBytes += next - entry.bytes
    entry.bytes = next
  }

  private remove(entry: Entry): void {
    if (entry.released) {
      return
    }
    this.totalBytes -= entry.bytes
    entry.bytes = 0
    entry.released = true
    this.entries.delete(entry.id)
  }
}

function safeMeasure(measure: () => number, fallback: number): number {
  try {
    const value = measure()
    return Number.isFinite(value) ? value : fallback
  } catch {
    return fallback
  }
}

/** The process-wide budgets, shared by every socket and service */
export interface ResourceBudgets {
  readonly execOutput: ResourceBudget
  readonly queuedInput: ResourceBudget
  readonly queuedOutput: ResourceBudget
  /**
   * Who each SSH connection works for, keyed by its ssh2 Client: the socket
   * records it at login so services can tag the holders they open
   */
  readonly owners: WeakMap<object, string>
}

export interface ResourceBudgetLimits {
  readonly maxTotalExecOutputBytes: number
  readonly maxTotalQueuedInputBytes: number
  readonly maxTotalQueuedOutputBytes: number
}

/** Read the process-wide limits from config, falling back to the defaults */
export function resolveResourceBudgetLimits(config: BudgetConfig): ResourceBudgetLimits {
  const ssh = config.ssh
  return {
    maxTotalExecOutputBytes:
      ssh?.maxTotalExecOutputBytes ?? STREAM_LIMITS.MAX_TOTAL_EXEC_OUTPUT_BYTES,
    maxTotalQueuedInputBytes:
      ssh?.maxTotalQueuedInputBytes ?? STREAM_LIMITS.MAX_TOTAL_QUEUED_INPUT_BYTES,
    maxTotalQueuedOutputBytes:
      ssh?.maxTotalQueuedOutputBytes ?? STREAM_LIMITS.MAX_TOTAL_QUEUED_OUTPUT_BYTES
  }
}

/** The config the budgets read; anything left out takes its default */
export interface BudgetConfig {
  readonly ssh?: Partial<Config['ssh']> | undefined
}

/** Create the budgets for one gateway process */
export function createResourceBudgets(config: BudgetConfig): ResourceBudgets {
  const limits = resolveResourceBudgetLimits(config)
  return {
    execOutput: new ResourceBudget('exec_output', limits.maxTotalExecOutputBytes),
    queuedInput: new ResourceBudget('queued_input', limits.maxTotalQueuedInputBytes),
    queuedOutput: new ResourceBudget('queued_output', limits.maxTotalQueuedOutputBytes),
    owners: new WeakMap()
  }
}
