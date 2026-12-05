// tests/unit/services/memory-backstop.vitest.ts
// The memory backstop's decisions: pressure against the closest ceiling,
// hysteresis between high and low water, which sockets to shed, cgroup
// parsing and config; and the sampler's behaviour on a fake source.

import { describe, expect, it, vi } from 'vitest'
import {
  MemoryBackstop,
  assessMemory,
  decideBackstopState,
  parseCgroupBytes,
  planShedding,
  resolveGarbageCollector,
  resolveMemoryThresholds,
  type MemorySample
} from '../../../app/services/memory-backstop.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ConfigSchema } from '../../../app/schemas/config-schema.js'

const sampleOf = (heapUsed: number, rss = heapUsed, cgroupUsage: number | null = null): MemorySample =>
  ({ heapUsed, external: 0, rss, cgroupUsage })
const THRESHOLDS = { high: 0.7, low: 0.55 }
const LIMITS = { floorSockets: 2, minSocketBytes: 100 }

describe('assessMemory', () => {
  it('uses the heap limit when there is no cgroup', () => {
    expect(assessMemory(sampleOf(500), { heapLimit: 1000, processLimit: null })).toEqual({
      pressure: 0.5,
      ceilingBytes: 1000
    })
  })

  it('uses whichever ceiling is closer', () => {
    const ceiling = { heapLimit: 1000, processLimit: 2000 }
    expect(assessMemory(sampleOf(300, 1800), ceiling)).toEqual({ pressure: 0.9, ceilingBytes: 2000 })
    expect(assessMemory(sampleOf(900, 1000), ceiling)).toEqual({ pressure: 0.9, ceilingBytes: 1000 })
  })

  it("counts the cgroup's own usage (kernel socket buffers) when it is larger than RSS", () => {
    const ceiling = { heapLimit: 10_000, processLimit: 1000 }
    expect(assessMemory(sampleOf(100, 300, 800), ceiling).pressure).toBeCloseTo(0.8)
  })
})

describe('decideBackstopState', () => {
  it('starts shedding at high-water and stops only below low-water', () => {
    let state = { shedding: false }
    state = decideBackstopState(state, 0.69, THRESHOLDS)
    expect(state.shedding).toBe(false)
    state = decideBackstopState(state, 0.7, THRESHOLDS)
    expect(state.shedding).toBe(true)
    state = decideBackstopState(state, 0.6, THRESHOLDS)
    expect(state.shedding).toBe(true)
    state = decideBackstopState(state, 0.54, THRESHOLDS)
    expect(state.shedding).toBe(false)
  })
})

describe('planShedding', () => {
  const sockets = [
    { id: 1, bytes: 50 },
    { id: 2, bytes: 5000 },
    { id: 3, bytes: 3000 },
    { id: 4, bytes: 200 },
    { id: 5, bytes: 10 }
  ]

  it('sheds the largest first until the excess is covered', () => {
    expect(planShedding(sockets, 4000, LIMITS)).toEqual([2])
    expect(planShedding(sockets, 6000, LIMITS)).toEqual([2, 3])
  })

  it('never sheds a socket that holds little', () => {
    expect(planShedding(sockets, 1_000_000, LIMITS)).toEqual([2, 3, 4])
  })

  it('keeps the floor of sockets connected', () => {
    expect(planShedding(sockets.slice(1, 3), 1_000_000, LIMITS)).toEqual([])
    expect(planShedding(sockets.slice(1, 4), 1_000_000, LIMITS)).toEqual([2])
  })

  it('sheds nothing without excess', () => {
    expect(planShedding(sockets, 0, LIMITS)).toEqual([])
  })
})

describe('parseCgroupBytes', () => {
  it('reads limits and treats "max" and huge values as no limit', () => {
    expect(parseCgroupBytes('1073741824\n')).toBe(1_073_741_824)
    expect(parseCgroupBytes('max\n')).toBeNull()
    expect(parseCgroupBytes('9223372036854771712')).toBeNull()
    expect(parseCgroupBytes(null)).toBeNull()
    expect(parseCgroupBytes('garbage')).toBeNull()
  })
})

const create = (heap: { used: number }, report = vi.fn()): MemoryBackstop =>
  new MemoryBackstop({
    thresholds: THRESHOLDS,
    source: { sample: () => sampleOf(heap.used), ceiling: () => ({ heapLimit: 1000, processLimit: null }) },
    limits: { floorSockets: 0, minSocketBytes: 10 },
    report
  })

describe('MemoryBackstop', () => {
  it('sheds the largest socket, reports counts only, and recovers', () => {
    const heap = { used: 500 }
    const report = vi.fn()
    const backstop = create(heap, report)
    const big = { usage: () => 300, shed: vi.fn() }
    const small = { usage: () => 20, shed: vi.fn() }
    const leaveBig = backstop.register(big)
    const leaveSmall = backstop.register(small)

    heap.used = 750
    backstop.tick()
    expect(backstop.isOverloaded()).toBe(true)
    expect(big.shed).toHaveBeenCalledTimes(1)
    expect(small.shed).not.toHaveBeenCalled()
    expect(report).toHaveBeenLastCalledWith({
      event: 'memory_shed',
      pressurePercent: 75,
      sockets: 1,
      shed: 1,
      refused: 0,
      collections: 0
    })

    heap.used = 500
    backstop.tick()
    expect(backstop.isOverloaded()).toBe(false)
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'memory_normal' }))
    leaveBig()
    leaveSmall()
    backstop.stop()
  })

  it('samples on an unref timer only while sockets are registered', () => {
    vi.useFakeTimers()
    const heap = { used: 100 }
    const onTick = vi.fn()
    const backstop = new MemoryBackstop({
      thresholds: THRESHOLDS,
      source: { sample: () => sampleOf(heap.used), ceiling: () => ({ heapLimit: 1000, processLimit: null }) },
      intervalMs: 250,
      onTick
    })
    vi.advanceTimersByTime(1000)
    expect(onTick).not.toHaveBeenCalled()
    const leave = backstop.register({ usage: () => 0, shed: vi.fn() })
    vi.advanceTimersByTime(1000)
    expect(onTick).toHaveBeenCalledTimes(4)
    leave()
    vi.advanceTimersByTime(1000)
    expect(onTick).toHaveBeenCalledTimes(4)
    vi.useRealTimers()
  })
})

const clocked = (heap: { used: number }, clock: { now: number }, sample = vi.fn(() => sampleOf(heap.used))): MemoryBackstop =>
  new MemoryBackstop({
    thresholds: THRESHOLDS,
    source: { sample, ceiling: () => ({ heapLimit: 1000, processLimit: null }) },
    intervalMs: 250,
    now: () => clock.now
  })

describe('MemoryBackstop never latches a refusal', () => {
  it('accepts at once after the last socket left during pressure and memory dropped', () => {
    const heap = { used: 100 }
    const clock = { now: 0 }
    const backstop = clocked(heap, clock)
    const leave = backstop.register({ usage: () => 0, shed: vi.fn() })
    heap.used = 800
    backstop.tick()
    expect(backstop.isOverloaded()).toBe(true)

    leave()
    heap.used = 300
    clock.now += 250
    expect(backstop.isOverloaded()).toBe(false)
    backstop.stop()
  })

  it('keeps sampling while shedding with no socket left, then stops', () => {
    vi.useFakeTimers()
    const heap = { used: 100 }
    const clock = { now: 0 }
    const backstop = clocked(heap, clock)
    const leave = backstop.register({ usage: () => 0, shed: vi.fn() })
    heap.used = 800
    backstop.tick()
    leave()
    expect(vi.getTimerCount()).toBe(1)

    heap.used = 300
    vi.advanceTimersByTime(250)
    clock.now += 250
    expect(vi.getTimerCount()).toBe(0)
    // Not overloaded, from the timer's own sample
    clock.now += 1
    expect(backstop.isOverloaded()).toBe(false)
    vi.useRealTimers()
  })

  it('re-samples for a refusal decision when the last sample is stale', () => {
    const heap = { used: 800 }
    const clock = { now: 0 }
    const sample = vi.fn(() => sampleOf(heap.used))
    const backstop = clocked(heap, clock, sample)

    expect(backstop.isOverloaded()).toBe(true)
    expect(sample).toHaveBeenCalledTimes(1)
    clock.now += 100
    expect(backstop.isOverloaded()).toBe(true)
    expect(sample).toHaveBeenCalledTimes(1)

    heap.used = 100
    clock.now += 200
    expect(backstop.isOverloaded()).toBe(false)
    expect(sample).toHaveBeenCalledTimes(2)
    backstop.stop()
  })
})

// Garbage left by sockets that are gone: only a collection frees it
interface GarbageHarness {
  readonly backstop: MemoryBackstop
  readonly collect: ReturnType<typeof vi.fn>
  readonly report: ReturnType<typeof vi.fn>
}

const withGarbage = (heap: { used: number; garbage: number }, clock: { now: number }): GarbageHarness => {
  const collect = vi.fn(() => {
    heap.used -= heap.garbage
    heap.garbage = 0
  })
  const report = vi.fn()
  const backstop = new MemoryBackstop({
    thresholds: THRESHOLDS,
    source: { sample: () => sampleOf(heap.used), ceiling: () => ({ heapLimit: 1000, processLimit: null }) },
    limits: { floorSockets: 0, minSocketBytes: 10 },
    intervalMs: 250,
    now: () => clock.now,
    collectGarbage: collect,
    collectEveryMs: 10_000,
    report
  })
  return { backstop, collect, report }
}

describe('MemoryBackstop forces a collection when nothing can be shed', () => {

  it('collects and accepts at once when the excess was garbage', () => {
    const heap = { used: 800, garbage: 600 }
    const clock = { now: 0 }
    const { backstop, collect } = withGarbage(heap, clock)
    // Before: refused until something else allocated and V8 collected
    expect(backstop.isOverloaded()).toBe(false)
    expect(collect).toHaveBeenCalledTimes(1)
    backstop.stop()
  })

  it('collects at most once per interval while it stays over', () => {
    const heap = { used: 800, garbage: 0 }
    const clock = { now: 0 }
    const { backstop, collect, report } = withGarbage(heap, clock)
    expect(backstop.isOverloaded()).toBe(true)
    expect(collect).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 39; i++) {
      clock.now += 250
      backstop.tick()
    }
    expect(collect).toHaveBeenCalledTimes(1)

    // Garbage piles up again; the next collection waits for the interval
    heap.garbage = 500
    clock.now += 250
    backstop.tick()
    expect(collect).toHaveBeenCalledTimes(2)
    expect(backstop.isOverloaded()).toBe(false)
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'memory_normal', collections: 2 }))
    backstop.stop()
  })

  it('does not collect while there is a socket to shed', () => {
    const heap = { used: 800, garbage: 600 }
    const clock = { now: 0 }
    const { backstop, collect } = withGarbage(heap, clock)
    backstop.register({ usage: () => 300, shed: vi.fn() })
    backstop.tick()
    expect(collect).not.toHaveBeenCalled()
    backstop.stop()
  })

  it('keeps the earlier decision when the collection throws', () => {
    const report = vi.fn()
    const backstop = new MemoryBackstop({
      thresholds: THRESHOLDS,
      source: { sample: () => sampleOf(800), ceiling: () => ({ heapLimit: 1000, processLimit: null }) },
      collectGarbage: () => {
        throw new Error('no')
      },
      report
    })
    expect(backstop.isOverloaded()).toBe(true)
    expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ event: 'memory_high', collections: 0 }))
    backstop.stop()
  })
})

describe('resolveGarbageCollector', () => {
  it('prefers --expose-gc, then v8.queryObjects, else none', () => {
    const gc = vi.fn()
    const query = vi.fn(() => 0)
    const exposed = resolveGarbageCollector({ gc, queryObjects: query })
    expect(exposed?.kind).toBe('gc')
    exposed?.collect()
    expect(gc).toHaveBeenCalledTimes(1)
    expect(query).not.toHaveBeenCalled()

    const fallback = resolveGarbageCollector({ gc: undefined, queryObjects: query })
    expect(fallback?.kind).toBe('query_objects')
    fallback?.collect()
    expect(query).toHaveBeenCalledWith(expect.any(Function), { format: 'count' })

    expect(resolveGarbageCollector({ gc: undefined, queryObjects: undefined })).toBeNull()
  })

  it('finds a collector in this process', () => {
    expect(resolveGarbageCollector()).not.toBeNull()
  })
})

describe('memory backstop config', () => {
  it('defaults to 70 and 55 percent and maps its environment variables', () => {
    expect(resolveMemoryThresholds(createCompleteDefaultConfig())).toEqual({ high: 0.7, low: 0.55 })
    expect(
      mapEnvironmentVariables({
        WEBSSH2_SSH_MEMORY_HIGH_WATER_PERCENT: '80',
        WEBSSH2_SSH_MEMORY_LOW_WATER_PERCENT: '60'
      })
    ).toMatchObject({ ssh: { memoryHighWaterPercent: 80, memoryLowWaterPercent: 60 } })
  })

  it('keeps low-water at or below high-water, and rejects values out of range', () => {
    expect(resolveMemoryThresholds({ ssh: { memoryHighWaterPercent: 50, memoryLowWaterPercent: 90 } }))
      .toEqual({ high: 0.5, low: 0.5 })
    const config = createCompleteDefaultConfig()
    expect(ConfigSchema.safeParse({ ...config, ssh: { ...config.ssh, memoryHighWaterPercent: 150 } }).success)
      .toBe(false)
  })
})

