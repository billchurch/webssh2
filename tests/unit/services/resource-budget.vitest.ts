// tests/unit/services/resource-budget.vitest.ts
// Process-wide budgets: admission, eviction of the largest holders, holders
// that cannot be evicted, and the config that sets the limits.

import { describe, expect, it, vi } from 'vitest'
import {
  ResourceBudget,
  createResourceBudgets,
  planBudgetAdmission,
  planBudgetEnforcement,
  resolveResourceBudgetLimits
} from '../../../app/services/resource-budget.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ConfigSchema } from '../../../app/schemas/config-schema.js'

const MIB = 1024 * 1024
const usage = (
  id: number,
  bytes: number,
  evictable = true,
  owner?: string
): { id: number; bytes: number; evictable: boolean; owner?: string } =>
  owner === undefined ? { id, bytes, evictable } : { id, bytes, evictable, owner }

describe('planBudgetAdmission', () => {
  it('admits while the total fits', () => {
    expect(planBudgetAdmission([usage(1, 10), usage(2, 20)], 1, 5, 100)).toEqual({ ok: true, value: [] })
  })

  it('evicts the largest holders first, only as many as needed', () => {
    const plan = planBudgetAdmission([usage(1, 0), usage(2, 50), usage(3, 40), usage(4, 30)], 1, 10, 100)
    expect(plan).toEqual({ ok: true, value: [2] })
  })

  it('never evicts a holder that holds less than the requester would', () => {
    const plan = planBudgetAdmission([usage(1, 40), usage(2, 45), usage(3, 30)], 1, 10, 100)
    expect(plan.ok).toBe(false)
  })

  it('never evicts the requester or a holder that cannot be evicted', () => {
    const plan = planBudgetAdmission([usage(1, 0), usage(2, 90, false)], 1, 20, 100)
    expect(plan.ok).toBe(false)
  })

  it('refuses when evicting every candidate is not enough', () => {
    const plan = planBudgetAdmission([usage(1, 0), usage(2, 30)], 1, 200, 100)
    expect(plan.ok).toBe(false)
  })
})

describe('planBudgetAdmission with owners', () => {
  it("evicts the requester's own other holders first", () => {
    const plan = planBudgetAdmission(
      [usage(1, 10, true, 'me'), usage(2, 30, true, 'me'), usage(3, 60, true, 'them')],
      1,
      20,
      100
    )
    expect(plan).toEqual({ ok: true, value: [2] })
  })

  it('weighs many small holders of one owner together', () => {
    // Each holder is smaller than the request; their owner holds far more
    const hog = [usage(2, 20, true, 'hog'), usage(3, 20, true, 'hog'), usage(4, 20, true, 'hog'), usage(5, 20, true, 'hog')]
    const plan = planBudgetAdmission([usage(1, 0, true, 'me'), ...hog], 1, 40, 100)
    expect(plan.ok).toBe(true)
    expect(plan.ok && plan.value).toHaveLength(1)
  })

  it('does not evict an owner that holds less than the requester would', () => {
    const plan = planBudgetAdmission(
      [usage(1, 50, true, 'me'), usage(2, 45, true, 'them')],
      1,
      20,
      100
    )
    expect(plan.ok).toBe(false)
  })
})

describe('planBudgetEnforcement', () => {
  it('evicts the owner holding the most first', () => {
    const usages = [
      usage(1, 40, true, 'one'),
      usage(2, 30, true, 'many'),
      usage(3, 30, true, 'many'),
      usage(4, 30, true, 'many')
    ]
    expect(planBudgetEnforcement(usages, 100)).toEqual([2])
  })

  it('evicts the largest until the total fits', () => {
    expect(planBudgetEnforcement([usage(1, 60), usage(2, 50), usage(3, 10)], 70)).toEqual([1])
    expect(planBudgetEnforcement([usage(1, 60), usage(2, 50), usage(3, 10)], 5)).toEqual([1, 2, 3])
  })

  it('does nothing within the limit, and skips holders that cannot be evicted', () => {
    expect(planBudgetEnforcement([usage(1, 60)], 70)).toEqual([])
    expect(planBudgetEnforcement([usage(1, 90, false), usage(2, 20)], 70)).toEqual([2])
  })
})

describe('ResourceBudget', () => {
  it('counts what holders grow and gives it back on release', () => {
    const budget = new ResourceBudget('test', 100)
    const a = budget.open({ evict: vi.fn() })
    expect(a.grow(40).ok).toBe(true)
    a.shrink(10)
    expect(budget.total()).toBe(30)
    a.release()
    expect(budget.total()).toBe(0)
    expect(budget.holders()).toBe(0)
  })

  it('evicts a larger holder so a small request fits', () => {
    const budget = new ResourceBudget('test', 100)
    const hogEvict = vi.fn()
    const hog = budget.open({ evict: hogEvict })
    hog.grow(95)
    const small = budget.open({ evict: vi.fn() })

    expect(small.grow(10).ok).toBe(true)

    expect(hogEvict).toHaveBeenCalledTimes(1)
    expect(hog.isReleased()).toBe(true)
    expect(budget.total()).toBe(10)
    // A released holder cannot add itself back
    hog.set(50)
    expect(budget.total()).toBe(10)
  })

  it('refuses a request when the others hold less than it would', () => {
    const budget = new ResourceBudget('test', 100)
    const other = budget.open({ evict: vi.fn() })
    other.grow(60)
    const big = budget.open({ evict: vi.fn() })

    const refused = big.grow(70)

    expect(refused).toEqual({
      ok: false,
      error: { budget: 'test', limit: 100, total: 60, incoming: 70 }
    })
    expect(budget.total()).toBe(60)
  })

  it('re-measures holders before evicting, so a drained holder is not cut', () => {
    const budget = new ResourceBudget('test', 100)
    let queued = 90
    const evict = vi.fn()
    const drained = budget.open({ measure: () => queued, evict })
    drained.set(90)
    queued = 0
    const small = budget.open({ evict: vi.fn() })

    expect(small.admit(20).ok).toBe(true)
    expect(evict).not.toHaveBeenCalled()
  })

  it('enforce() evicts the largest measured holders once the total is over', () => {
    const budget = new ResourceBudget('test', 100)
    const evictA = vi.fn()
    const evictB = vi.fn()
    budget.open({ measure: () => 80, evict: evictA }).set(80)
    budget.open({ measure: () => 40, evict: evictB }).set(40)

    budget.enforce()

    expect(evictA).toHaveBeenCalledTimes(1)
    expect(evictB).not.toHaveBeenCalled()
    expect(budget.total()).toBe(40)
  })

  it('frees the budget even when an eviction throws', () => {
    const budget = new ResourceBudget('test', 100)
    budget.open({
      evict: () => {
        throw new Error('boom')
      }
    }).grow(100)
    const small = budget.open({ evict: vi.fn() })
    expect(small.grow(1).ok).toBe(true)
    expect(budget.total()).toBe(1)
  })
})

describe('budget config', () => {
  it('ships defaults well above normal use', () => {
    const config = createCompleteDefaultConfig()
    expect(resolveResourceBudgetLimits(config)).toEqual({
      maxTotalExecOutputBytes: 128 * MIB,
      maxTotalQueuedInputBytes: 64 * MIB,
      maxTotalQueuedOutputBytes: 128 * MIB
    })
    const budgets = createResourceBudgets({})
    expect(budgets.queuedInput.limit).toBe(64 * MIB)
  })

  it('maps the environment variables', () => {
    const result = mapEnvironmentVariables({
      WEBSSH2_SSH_MAX_TOTAL_EXEC_OUTPUT_BYTES: '1048576',
      WEBSSH2_SSH_MAX_TOTAL_QUEUED_INPUT_BYTES: '2097152',
      WEBSSH2_SSH_MAX_TOTAL_QUEUED_OUTPUT_BYTES: '3145728'
    })
    expect(result).toMatchObject({
      ssh: {
        maxTotalExecOutputBytes: MIB,
        maxTotalQueuedInputBytes: 2 * MIB,
        maxTotalQueuedOutputBytes: 3 * MIB
      }
    })
  })

  it('rejects values that are not positive integers', () => {
    const config = createCompleteDefaultConfig()
    const bad = { ...config, ssh: { ...config.ssh, maxTotalQueuedOutputBytes: 0 } }
    expect(ConfigSchema.safeParse(bad).success).toBe(false)
  })
})
