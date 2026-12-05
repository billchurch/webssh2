/**
 * Process-level memory backstop.
 *
 * The per-socket limits and process-wide budgets bound what they count;
 * this bounds what they do not. It samples the process's memory about every
 * 250 ms and compares it with a ceiling: the V8 heap limit, and the cgroup
 * memory limit when there is one, whichever is closer. Above the high-water
 * mark the gateway refuses new sockets and logins, and sheds the sockets
 * holding the most accounted memory, largest first, until usage falls below
 * the low-water mark. It never sheds a socket that holds little (baseline
 * memory is not a socket's fault), and never below a small floor of sockets.
 *
 * Over the mark with nothing to shed, the memory is often garbage that V8
 * has not collected yet: a gateway that refuses everything allocates
 * nothing, so nothing prompts a collection. The backstop then forces a full
 * collection (at most once per `collectEveryMs`) and decides again on a new
 * sample.
 *
 * The decisions are pure functions; MemoryBackstop does the sampling.
 *
 * @module services/memory-backstop
 */

import { readFileSync } from 'node:fs'
import { getHeapStatistics, queryObjects } from 'node:v8'
import type { Config } from '../types/config.js'
import { MEMORY_BACKSTOP } from '../constants/core.js'

/** One sample of the process's memory, in bytes */
export interface MemorySample {
  readonly heapUsed: number
  /** Memory outside the V8 heap: Buffers and other native allocations */
  readonly external: number
  readonly rss: number
  /** The cgroup's own count (includes kernel socket buffers), when readable */
  readonly cgroupUsage: number | null
}

/** What the sample is measured against, in bytes */
export interface MemoryCeiling {
  readonly heapLimit: number
  /** The cgroup memory limit, or null when there is none */
  readonly processLimit: number | null
}

export interface MemoryThresholds {
  /** Fraction of the ceiling (0..1) at which shedding starts */
  readonly high: number
  /** Fraction of the ceiling below which shedding stops */
  readonly low: number
}

export interface MemoryAssessment {
  /** Usage as a fraction of the ceiling that is closest (0..1, can exceed 1) */
  readonly pressure: number
  /** Bytes of the closest ceiling, to turn fractions into bytes */
  readonly ceilingBytes: number
}

/**
 * How close the process is to its ceiling: the larger of heap use against
 * the heap limit and process use (RSS, or the cgroup's count when larger)
 * against the cgroup limit. Pure function.
 */
export function assessMemory(sample: MemorySample, ceiling: MemoryCeiling): MemoryAssessment {
  const heap = { pressure: sample.heapUsed / ceiling.heapLimit, ceilingBytes: ceiling.heapLimit }
  if (ceiling.processLimit === null) {
    return heap
  }
  const used = Math.max(sample.rss, sample.cgroupUsage ?? 0)
  const process = { pressure: used / ceiling.processLimit, ceilingBytes: ceiling.processLimit }
  return process.pressure > heap.pressure ? process : heap
}

export interface BackstopState {
  /** Shedding (and refusing new work) until pressure falls below low-water */
  readonly shedding: boolean
}

/** Enter shedding at high-water, leave it below low-water. Pure function. */
export function decideBackstopState(
  state: BackstopState,
  pressure: number,
  thresholds: MemoryThresholds
): BackstopState {
  if (state.shedding) {
    return { shedding: pressure >= thresholds.low }
  }
  return { shedding: pressure >= thresholds.high }
}

/** A socket as the shedding plan sees it */
export interface SheddableUsage {
  readonly id: number
  /** Bytes accounted to the socket in the budgets */
  readonly bytes: number
}

export interface ShedLimits {
  /** Never shed when this many sockets or fewer are connected */
  readonly floorSockets: number
  /** A socket holding less than this is never shed */
  readonly minSocketBytes: number
}

/**
 * The sockets to shed to free `excessBytes`, largest first. Only sockets
 * holding at least `minSocketBytes` qualify, and at least `floorSockets`
 * stay connected. At least one qualifying socket is shed while there is any
 * excess, since what a socket frees can only be estimated. Pure function.
 */
export function planShedding(
  sockets: readonly SheddableUsage[],
  excessBytes: number,
  limits: ShedLimits
): readonly number[] {
  if (excessBytes <= 0) {
    return []
  }
  const room = sockets.length - limits.floorSockets
  if (room <= 0) {
    return []
  }
  const candidates = sockets
    .filter((socket) => socket.bytes >= limits.minSocketBytes)
    .toSorted((a, b) => b.bytes - a.bytes)
  const victims: number[] = []
  let freed = 0
  for (const candidate of candidates) {
    if (victims.length >= room || freed >= excessBytes) {
      break
    }
    victims.push(candidate.id)
    freed += candidate.bytes
  }
  return victims
}

/** Read the backstop thresholds from config (percent), with defaults */
export function resolveMemoryThresholds(config: { readonly ssh?: Partial<Config['ssh']> | undefined }): MemoryThresholds {
  const high = (config.ssh?.memoryHighWaterPercent ?? MEMORY_BACKSTOP.HIGH_WATER_PERCENT) / 100
  const lowPercent = config.ssh?.memoryLowWaterPercent ?? MEMORY_BACKSTOP.LOW_WATER_PERCENT
  // Low-water above high-water would never stop shedding
  return { high, low: Math.min(lowPercent / 100, high) }
}

// ── Adapter ─────────────────────────────────────────────────────────────

const CGROUP_V2_LIMIT = '/sys/fs/cgroup/memory.max'
const CGROUP_V2_USAGE = '/sys/fs/cgroup/memory.current'
const CGROUP_V1_LIMIT = '/sys/fs/cgroup/memory/memory.limit_in_bytes'
const CGROUP_V1_USAGE = '/sys/fs/cgroup/memory/memory.usage_in_bytes'
/** cgroup v1 reports "no limit" as a number near 2^63 */
const CGROUP_UNLIMITED = 2 ** 60

/** Read a cgroup memory file as bytes; null when absent or unlimited */
export function parseCgroupBytes(text: string | null): number | null {
  if (text === null) {
    return null
  }
  const trimmed = text.trim()
  if (trimmed === '' || trimmed === 'max') {
    return null
  }
  const value = Number(trimmed)
  return Number.isFinite(value) && value > 0 && value < CGROUP_UNLIMITED ? value : null
}

function readText(path: string): string | null {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed cgroup paths
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** Where the backstop reads memory from; injectable for tests */
export interface MemorySource {
  sample(): MemorySample
  ceiling(): MemoryCeiling
}

/** The running process, and its cgroup when it has one */
export function createProcessMemorySource(): MemorySource {
  const v2 = parseCgroupBytes(readText(CGROUP_V2_LIMIT))
  const processLimit = v2 ?? parseCgroupBytes(readText(CGROUP_V1_LIMIT))
  const usagePath = v2 === null ? CGROUP_V1_USAGE : CGROUP_V2_USAGE
  const heapLimit = getHeapStatistics().heap_size_limit
  return {
    sample(): MemorySample {
      const usage = process.memoryUsage()
      return {
        heapUsed: usage.heapUsed,
        external: usage.external + usage.arrayBuffers,
        rss: usage.rss,
        cgroupUsage: processLimit === null ? null : parseCgroupBytes(readText(usagePath))
      }
    },
    ceiling: () => ({ heapLimit, processLimit })
  }
}

/** How a full garbage collection is forced, when it can be */
export type GarbageCollectorKind = 'gc' | 'query_objects'

export interface GarbageCollector {
  readonly kind: GarbageCollectorKind
  /** Run a full, synchronous garbage collection */
  collect(): void
}

/** What the process offers to force a collection; injectable for tests */
export interface GarbageCollectorCandidates {
  /** `globalThis.gc`, present when node runs with --expose-gc */
  readonly gc: unknown
  /** `v8.queryObjects`, which runs a full collection before it counts */
  readonly queryObjects: unknown
}

/** Never instantiated: queryObjects counts none and only its collection matters */
class CollectionProbe {}

/**
 * The best way to force a full collection: `globalThis.gc` when node runs
 * with --expose-gc (the npm start script and the Docker image do), else
 * `v8.queryObjects`, which performs a full collection before it scans the
 * heap (Node 20.13+, so every supported version; it prints one
 * ExperimentalWarning on first use). Null when neither is there.
 */
export function resolveGarbageCollector(
  candidates: GarbageCollectorCandidates = {
    gc: Reflect.get(globalThis, 'gc'),
    queryObjects
  }
): GarbageCollector | null {
  const { gc, queryObjects: query } = candidates
  if (typeof gc === 'function') {
    return { kind: 'gc', collect: () => { Reflect.apply(gc, undefined, []) } }
  }
  if (typeof query === 'function') {
    return {
      kind: 'query_objects',
      collect: () => { Reflect.apply(query, undefined, [CollectionProbe, { format: 'count' }]) }
    }
  }
  return null
}

/** A socket the backstop may shed */
export interface SheddableSocket {
  /** Bytes accounted to the socket in the budgets now */
  usage(): number
  /** Disconnect it, dropping what it holds */
  shed(): void
}

/** What the backstop reports after a tick that changed something */
export interface BackstopReport {
  readonly event: 'memory_high' | 'memory_shed' | 'memory_normal'
  readonly pressurePercent: number
  readonly sockets: number
  readonly shed: number
  readonly refused: number
  /** Full collections forced since the last report of memory_normal */
  readonly collections: number
}

export interface MemoryBackstopOptions {
  readonly thresholds: MemoryThresholds
  readonly source: MemorySource
  readonly intervalMs?: number
  readonly limits?: ShedLimits
  /** Called each tick, for work that should run on the same clock */
  readonly onTick?: () => void
  readonly report?: (report: BackstopReport) => void
  /** Forces a full garbage collection; without it none is forced */
  readonly collectGarbage?: () => void
  /** Least time between two forced collections (ms) */
  readonly collectEveryMs?: number
  /** Clock (ms), injectable for tests */
  readonly now?: () => number
}

/** Samples memory, refuses new work and sheds sockets under pressure */
export class MemoryBackstop {
  private readonly sockets = new Map<number, SheddableSocket>()
  private nextId = 1
  private state: BackstopState = { shedding: false }
  private timer: ReturnType<typeof setInterval> | null = null
  private refused = 0
  private readonly limits: ShedLimits
  private readonly intervalMs: number
  private readonly now: () => number
  private lastSampleAt: number | null = null
  private lastCollectAt: number | null = null
  private collections = 0
  private stopped = false

  constructor(private readonly options: MemoryBackstopOptions) {
    this.limits = options.limits ?? {
      floorSockets: MEMORY_BACKSTOP.FLOOR_SOCKETS,
      minSocketBytes: MEMORY_BACKSTOP.MIN_SOCKET_BYTES
    }
    this.intervalMs = options.intervalMs ?? MEMORY_BACKSTOP.INTERVAL_MS
    this.now = options.now ?? Date.now
  }

  /**
   * True while new sockets and logins should be refused. Decided on a fresh
   * sample: one older than the interval is taken again first, so a refusal
   * never outlives the pressure (also when no timer is running).
   */
  isOverloaded(): boolean {
    const last = this.lastSampleAt
    if (last === null || this.now() - last >= this.intervalMs) {
      this.tick()
    }
    return this.state.shedding
  }

  /** Count a refusal (for the report) */
  noteRefused(): void {
    this.refused++
  }

  /** Track a socket; the returned function stops tracking it */
  register(socket: SheddableSocket): () => void {
    const id = this.nextId++
    this.sockets.set(id, socket)
    this.start()
    return () => {
      this.sockets.delete(id)
      this.stopWhenIdle()
    }
  }

  /** One sampling step; the timer calls it, tests may too */
  tick(): void {
    this.lastSampleAt = this.now()
    this.options.onTick?.()
    const was = this.state
    let assessment = this.assess(was)
    const shed = this.state.shedding ? this.shed(assessment) : 0
    // Nothing to shed: what is left may be garbage nobody prompts V8 to
    // collect; collect it and decide again
    if (this.state.shedding && shed === 0 && this.collect()) {
      assessment = this.assess(was)
    }
    this.reportChange(was, assessment, shed)
    // Keep sampling while shedding, sockets or not, so the state clears as
    // soon as memory falls; idle and calm, the timer stops
    if (this.state.shedding) {
      this.start()
    } else {
      this.stopWhenIdle()
    }
  }

  /** Stop for good (the services are being disposed) */
  stop(): void {
    this.stopped = true
    this.stopTimer()
  }

  /** Sample, and decide the state from `was` on that sample */
  private assess(was: BackstopState): MemoryAssessment {
    const assessment = assessMemory(this.options.source.sample(), this.options.source.ceiling())
    this.state = decideBackstopState(was, assessment.pressure, this.options.thresholds)
    return assessment
  }

  /** Force a full collection unless one ran too recently; true when it ran */
  private collect(): boolean {
    const collectGarbage = this.options.collectGarbage
    if (collectGarbage === undefined) {
      return false
    }
    const now = this.now()
    const every = this.options.collectEveryMs ?? MEMORY_BACKSTOP.COLLECT_EVERY_MS
    if (this.lastCollectAt !== null && now - this.lastCollectAt < every) {
      return false
    }
    this.lastCollectAt = now
    try {
      collectGarbage()
    } catch {
      // A failed collection leaves the decision to the sample already taken
      return false
    }
    this.collections++
    return true
  }

  private stopWhenIdle(): void {
    if (this.sockets.size === 0 && !this.state.shedding) {
      this.stopTimer()
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private start(): void {
    if (this.timer !== null || this.stopped) {
      return
    }
    this.timer = setInterval(() => {
      this.tick()
    }, this.intervalMs)
    this.timer.unref()
  }

  private shed(assessment: MemoryAssessment): number {
    const excess = (assessment.pressure - this.options.thresholds.low) * assessment.ceilingBytes
    const usages: SheddableUsage[] = []
    for (const [id, socket] of this.sockets) {
      usages.push({ id, bytes: safeUsage(socket) })
    }
    const victims = planShedding(usages, excess, this.limits)
    for (const id of victims) {
      const socket = this.sockets.get(id)
      this.sockets.delete(id)
      try {
        socket?.shed()
      } catch {
        // Shedding one socket must not stop the others
      }
    }
    return victims.length
  }

  private reportChange(was: BackstopState, assessment: MemoryAssessment, shed: number): void {
    const report = this.options.report
    if (report === undefined) {
      return
    }
    const base = {
      pressurePercent: Math.round(assessment.pressure * 100),
      sockets: this.sockets.size,
      shed,
      refused: this.refused,
      collections: this.collections
    }
    if (shed > 0) {
      report({ event: 'memory_shed', ...base })
    } else if (this.state.shedding && !was.shedding) {
      report({ event: 'memory_high', ...base })
    } else if (!this.state.shedding && was.shedding) {
      report({ event: 'memory_normal', ...base })
      this.refused = 0
      this.collections = 0
    }
  }
}

function safeUsage(socket: SheddableSocket): number {
  try {
    const bytes = socket.usage()
    return Number.isFinite(bytes) ? bytes : 0
  } catch {
    return 0
  }
}
