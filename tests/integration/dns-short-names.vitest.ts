// tests/integration/dns-short-names.vitest.ts
// Short host names (no dot), localhost and /etc/hosts names go to the
// system resolver (dns.lookup), which applies search domains and nsswitch.
// That path runs on libuv's pool, so its concurrency is bounded, but a busy
// pool makes logins wait in a bounded queue instead of failing at once.

import { describe, expect, it, vi } from 'vitest'
import type { Result } from '../../app/types/result.js'
import { createBoundedResolver, FALLBACK_QUEUE_LIMITS } from '../../app/ssh/bounded-resolver.js'
import { resolveHostname, type ResolvedHost } from '../../app/ssh/hostname-resolver.js'
import type { StartCaresQuery } from '../../app/ssh/cares-query.js'
import { TEST_IPS } from '../test-constants.js'

const CLIENT_A = '198.51.100.21'
const CLIENT_B = '198.51.100.22'

/** c-ares must not be asked for these names at all. */
const caresNeverCalled = vi.fn<StartCaresQuery>(() => {
  throw new Error('c-ares should not be used for this name')
})

/** A system resolver whose lookups end only when the test says so. */
const heldLookup = (): {
  readonly lookup: (hostname: string) => Promise<Result<ResolvedHost>>
  readonly started: string[]
  readonly finishAll: () => void
} => {
  const started: string[] = []
  const finishers: Array<() => void> = []
  const lookup = (hostname: string): Promise<Result<ResolvedHost>> =>
    new Promise((resolve) => {
      started.push(hostname)
      finishers.push(() => {
        resolve({ ok: true, value: { hostname, addresses: [TEST_IPS.PRIVATE_10] } })
      })
    })
  return {
    lookup,
    started,
    finishAll: () => {
      for (const finish of finishers.splice(0)) {
        finish()
      }
    }
  }
}

const messageOf = (result: Result<ResolvedHost>): string => (result.ok ? '' : result.error.message)

describe('short names and the system resolver path', () => {
  it('resolves 10 concurrent logins to localhost, from one client and from many', async () => {
    const resolver = createBoundedResolver({ startQuery: caresNeverCalled, lookup: resolveHostname })

    const fromMany = await Promise.all(
      Array.from({ length: 10 }, (_unused, i) => resolver('localhost', `203.0.113.${i + 1}`)))
    const fromOne = await Promise.all(
      Array.from({ length: 2 }, () => resolver('localhost', CLIENT_A)))

    for (const result of [...fromMany, ...fromOne]) {
      expect(result.ok).toBe(true)
    }
    expect(caresNeverCalled).not.toHaveBeenCalled()
  })

  it('sends single-label names straight to the system resolver', async () => {
    const held = heldLookup()
    const resolver = createBoundedResolver({ startQuery: caresNeverCalled, lookup: held.lookup })

    const pending = resolver('sshd-pw', CLIENT_A)
    await vi.waitFor(() => {
      expect(held.started).toEqual(['sshd-pw'])
    })
    held.finishAll()
    expect((await pending).ok).toBe(true)
    expect(caresNeverCalled).not.toHaveBeenCalled()
  })

  it('makes another client wait for a slow short name, not fail, within the deadline', async () => {
    const held = heldLookup()
    const resolver = createBoundedResolver({
      startQuery: caresNeverCalled,
      lookup: held.lookup,
      fallbackMaxInFlight: 1,
      timeoutMs: 5000
    })

    // Client A's slow name holds the only slot
    const slow = resolver('slow-short', CLIENT_A)
    // Client B queues behind it instead of being refused
    const waiting = resolver('other-short', CLIENT_B)
    await vi.waitFor(() => {
      expect(held.started).toEqual(['slow-short'])
    })

    held.finishAll()
    expect((await slow).ok).toBe(true)
    await vi.waitFor(() => {
      expect(held.started).toEqual(['slow-short', 'other-short'])
    })
    held.finishAll()
    expect((await waiting).ok).toBe(true)
  })

  it('refuses at the deadline a login still waiting in the queue', async () => {
    const held = heldLookup()
    const resolver = createBoundedResolver({
      startQuery: caresNeverCalled,
      lookup: held.lookup,
      fallbackMaxInFlight: 1,
      timeoutMs: 200
    })

    void resolver('slow-short', CLIENT_A)
    const waiting = await resolver('other-short', CLIENT_B)

    expect(messageOf(waiting)).toContain('lookup timed out')
    expect(held.started).toEqual(['slow-short'])
    held.finishAll()
  })

  it('refuses at once when the queue is full, per client and in total', async () => {
    const held = heldLookup()
    const resolver = createBoundedResolver({
      startQuery: caresNeverCalled,
      lookup: held.lookup,
      fallbackMaxInFlight: 1,
      timeoutMs: 5000
    })

    void resolver('busy-short', CLIENT_A)
    // Client B may queue its allowance, then is refused
    const queued = Array.from({ length: FALLBACK_QUEUE_LIMITS.MAX_PER_CLIENT }, (_unused, i) =>
      resolver(`b${i}`, CLIENT_B))
    expect(messageOf(await resolver('b-over', CLIENT_B))).toContain('too many lookups')

    // Fill the rest of the total queue from many clients, then one more is refused
    const others = Array.from(
      { length: FALLBACK_QUEUE_LIMITS.MAX_QUEUED - FALLBACK_QUEUE_LIMITS.MAX_PER_CLIENT },
      (_unused, i) => resolver(`c${i}`, `192.0.2.${(i % 250) + 1}`))
    expect(messageOf(await resolver('one-too-many', '198.51.100.99'))).toContain('too many lookups')

    // Everyone queued is served once the pool frees up
    held.finishAll()
    for (let round = 0; round < 1000 && held.started.length < 1 + queued.length + others.length; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      held.finishAll()
    }
    held.finishAll()
    for (const result of await Promise.all([...queued, ...others])) {
      expect(result.ok).toBe(true)
    }
  })
})
