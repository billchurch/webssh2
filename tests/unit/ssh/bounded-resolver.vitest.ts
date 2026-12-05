// tests/unit/ssh/bounded-resolver.vitest.ts
// Limits on name lookups: c-ares per client and in total, a deadline per
// name, and a getaddrinfo fallback that never takes more than one slot.

import { describe, expect, it, vi } from 'vitest'
import type { LookupAddress } from 'node:dns'
import {
  CARES_QUEUE_LIMITS,
  clientKeyOf,
  createBoundedResolver,
  FALLBACK_LIMITS,
  FALLBACK_QUEUE_LIMITS,
  type BoundedResolver,
  type BoundedResolverOptions,
  needsSystemResolver,
  replayLookup,
  UNKNOWN_CLIENT
} from '../../../app/ssh/bounded-resolver.js'
import type { CaresFailure, StartCaresQuery } from '../../../app/ssh/cares-query.js'
import type { ResolvedHost } from '../../../app/ssh/hostname-resolver.js'
import type { Result } from '../../../app/types/result.js'
import { DNS_DEFAULTS } from '../../../app/constants/index.js'
import { TEST_IPS } from '../../test-constants.js'
import { noHostsFile } from '../../test-utils.js'

const CLIENT_A = '198.51.100.1'
const CLIENT_B = '198.51.100.2'

type QueryResult = Result<string[], CaresFailure>

interface PendingQuery {
  readonly hostname: string
  readonly settle: (result: QueryResult) => void
  cancelled: boolean
}

/** c-ares queries that finish only when the test says so. */
const controlledQueries = (): { readonly start: StartCaresQuery; readonly pending: PendingQuery[] } => {
  const pending: PendingQuery[] = []
  const start: StartCaresQuery = (hostname) => {
    let resolveResult: ((result: QueryResult) => void) | undefined
    const result = new Promise<QueryResult>((resolve) => {
      resolveResult = resolve
    })
    const settle = (value: QueryResult): void => {
      resolveResult?.(value)
    }
    const entry: PendingQuery = { hostname, settle, cancelled: false }
    pending.push(entry)
    return {
      result,
      cancel: () => {
        entry.cancelled = true
        settle({ ok: false, error: { kind: 'error', error: new Error('ECANCELLED') } })
      }
    }
  }
  return { start, pending }
}

const answered = (address: string): QueryResult => ({ ok: true, value: [address] })
const notFound: QueryResult = { ok: false, error: { kind: 'not-found' } }

/** c-ares that times out on every name. */
const failing: StartCaresQuery = () => ({
  result: Promise.resolve({
    ok: false,
    error: { kind: 'error', error: Object.assign(new Error('queryA ETIMEOUT x'), { code: 'ETIMEOUT' }) }
  }),
  cancel: () => undefined
})

/** c-ares that knows no name. */
const missing: StartCaresQuery = () => ({ result: Promise.resolve(notFound), cancel: () => undefined })

const messageOf = (result: Result<ResolvedHost>): string => (result.ok ? '' : result.error.message)

/** Let queued promise callbacks run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve()
  }
}

/** Defaults for these tests: no hosts file, so nothing is read from disk. */
const resolverWith = (options: BoundedResolverOptions): BoundedResolver =>
  createBoundedResolver({ hostsLookup: noHostsFile, ...options })

describe('createBoundedResolver', () => {
  it('defaults to 4 running per client and 64 in total, 5 s attempts, and 2 system resolver lookups', () => {
    expect(DNS_DEFAULTS.MAX_PER_CLIENT).toBe(4)
    expect(DNS_DEFAULTS.MAX_IN_FLIGHT).toBe(64)
    expect(DNS_DEFAULTS.ATTEMPT_TIMEOUT_MS).toBe(5000)
    expect(DNS_DEFAULTS.FALLBACK_MAX_IN_FLIGHT).toBe(2)
    expect(FALLBACK_LIMITS).toEqual({ MAX_PER_CLIENT: 1 })
    expect(CARES_QUEUE_LIMITS).toEqual({ MAX_QUEUED: 256, MAX_PER_CLIENT: 32 })
    expect(FALLBACK_QUEUE_LIMITS).toEqual({ MAX_QUEUED: 128, MAX_PER_CLIENT: 32 })
  })

  it('queues a client over its running allowance and lets another client through at once', async () => {
    const queries = controlledQueries()
    const resolver = resolverWith({ startQuery: queries.start, maxPerClient: 2, maxInFlight: 8 })

    void resolver('a.example.test', CLIENT_A)
    void resolver('b.example.test', CLIENT_A)
    const third = resolver('c.example.test', CLIENT_A)
    void resolver('d.example.test', CLIENT_B)
    await flush()
    expect(queries.pending.map((entry) => entry.hostname)).toEqual([
      'a.example.test',
      'b.example.test',
      'd.example.test'
    ])

    // When one of client A's queries ends, its waiting lookup starts
    queries.pending[0]?.settle(answered(TEST_IPS.PRIVATE_10))
    await flush()
    expect(queries.pending[3]?.hostname).toBe('c.example.test')
    queries.pending[3]?.settle(answered(TEST_IPS.PRIVATE_10))
    expect((await third).ok).toBe(true)
  })

  it('refuses at once when the queue is full, with a temporary-failure code', async () => {
    const queries = controlledQueries()
    const resolver = resolverWith({ startQuery: queries.start, maxPerClient: 1, maxInFlight: 1 })

    void resolver('running.example.test', CLIENT_A)
    const waiting = Array.from({ length: CARES_QUEUE_LIMITS.MAX_PER_CLIENT }, (_unused, i) =>
      resolver(`w${i}.example.test`, CLIENT_A))
    const over = await resolver('over.example.test', CLIENT_A)
    expect(messageOf(over)).toContain('too many lookups in progress')
    expect((over.ok ? undefined : over.error) as { code?: string } | undefined).toMatchObject({ code: 'EAI_AGAIN' })
    expect(waiting).toHaveLength(CARES_QUEUE_LIMITS.MAX_PER_CLIENT)
  })

  it('cancels the query at the deadline and frees its slot at once', async () => {
    vi.useFakeTimers()
    try {
      const queries = controlledQueries()
      const resolver = resolverWith({
        startQuery: queries.start,
        maxPerClient: 1,
        timeoutMs: 1000
      })

      const first = resolver('hang.example.test', CLIENT_A)
      await vi.advanceTimersByTimeAsync(1001)
      expect(messageOf(await first)).toContain('lookup timed out')
      expect(queries.pending[0]?.cancelled).toBe(true)

      const next = resolver('next.example.test', CLIENT_A)
      await flush()
      queries.pending[1]?.settle(answered(TEST_IPS.PRIVATE_10))
      expect(await next).toEqual({
        ok: true,
        value: { hostname: 'next.example.test', addresses: [TEST_IPS.PRIVATE_10] }
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives "lookup timed out" to a lookup still queued at its deadline', async () => {
    vi.useFakeTimers()
    try {
      const queries = controlledQueries()
      const resolver = resolverWith({ startQuery: queries.start, maxPerClient: 1, timeoutMs: 1000 })

      void resolver('hang.example.test', CLIENT_A)
      const queued = resolver('queued.example.test', CLIENT_A)
      await vi.advanceTimersByTimeAsync(1001)
      expect(messageOf(await queued)).toContain('lookup timed out')
      expect(queries.pending.map((entry) => entry.hostname)).toEqual(['hang.example.test'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('passes IP literals through without a query', async () => {
    const queries = controlledQueries()
    const resolver = resolverWith({ startQuery: queries.start })

    expect(await resolver(TEST_IPS.PRIVATE_10, CLIENT_A)).toEqual({
      ok: true,
      value: { hostname: TEST_IPS.PRIVATE_10, addresses: [TEST_IPS.PRIVATE_10] }
    })
    expect(queries.pending).toHaveLength(0)
  })

  it('answers from the hosts file without a query', async () => {
    const queries = controlledQueries()
    const lookup = vi.fn()
    const resolver = createBoundedResolver({
      startQuery: queries.start,
      lookup,
      hostsLookup: (name) => (name === 'listed.example.test' ? [TEST_IPS.PRIVATE_10] : undefined)
    })

    expect(await resolver('listed.example.test', CLIENT_A)).toEqual({
      ok: true,
      value: { hostname: 'listed.example.test', addresses: [TEST_IPS.PRIVATE_10] }
    })
    expect(queries.pending).toHaveLength(0)
    expect(lookup).not.toHaveBeenCalled()
  })

  it('puts lookups without a client address in one shared allowance', async () => {
    const queries = controlledQueries()
    const resolver = resolverWith({ startQuery: queries.start, maxPerClient: 1 })

    void resolver('a.example.test', undefined)
    void resolver('b.example.test', UNKNOWN_CLIENT)
    await flush()
    expect(queries.pending.map((entry) => entry.hostname)).toEqual(['a.example.test'])
  })

  it('reports a c-ares error without trying getaddrinfo', async () => {
    const lookup = vi.fn()
    const resolver = resolverWith({ startQuery: failing, lookup })

    expect(messageOf(await resolver('x.example.test', CLIENT_A))).toContain('ETIMEOUT')
    expect(lookup).not.toHaveBeenCalled()
  })

  it('falls back to getaddrinfo for a name c-ares does not know; a busy fallback makes others wait', async () => {
    const queries = controlledQueries()
    const finishers: Array<() => void> = []
    const lookup = vi.fn((hostname: string) =>
      new Promise<Result<ResolvedHost>>((resolve) => {
        finishers.push(() => {
          resolve({ ok: true, value: { hostname, addresses: [TEST_IPS.LOCALHOST] } })
        })
      }))
    const resolver = resolverWith({ startQuery: queries.start, lookup, fallbackMaxInFlight: 1 })

    const first = resolver('hosts-only.example.test', CLIENT_A)
    await flush()
    queries.pending[0]?.settle(notFound)
    await vi.waitFor(() => {
      expect(lookup).toHaveBeenCalledTimes(1)
    })

    // The only slot is taken: the second name waits instead of failing
    const second = resolver('other.example.test', CLIENT_B)
    await flush()
    queries.pending[1]?.settle(notFound)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(lookup).toHaveBeenCalledTimes(1)

    finishers[0]?.()
    expect((await first).ok).toBe(true)
    await vi.waitFor(() => {
      expect(lookup).toHaveBeenCalledTimes(2)
    })
    finishers[1]?.()
    expect((await second).ok).toBe(true)
  })

  it('turns a fallback that throws into an error result and frees its slot', async () => {
    const lookup = vi.fn(() => Promise.reject(new Error('boom')))
    const resolver = resolverWith({ startQuery: missing, lookup })

    expect(messageOf(await resolver('a.example.test', CLIENT_A))).toBe('boom')
    expect(messageOf(await resolver('b.example.test', CLIENT_A))).toBe('boom')
  })
})

describe('needsSystemResolver', () => {
  it('sends single-label names and localhost to the system resolver', () => {
    expect(needsSystemResolver('sshd-pw')).toBe(true)
    expect(needsSystemResolver('localhost')).toBe(true)
    expect(needsSystemResolver('LOCALHOST.')).toBe(true)
    expect(needsSystemResolver('app.localhost')).toBe(true)
    expect(needsSystemResolver('db.internal')).toBe(false)
    expect(needsSystemResolver('host.example.com.')).toBe(false)
  })
})

describe('clientKeyOf', () => {
  it('counts an IPv6 client per /64 and an IPv4 client per address', () => {
    expect(clientKeyOf('2001:db8:1:2:aaaa::1')).toBe(clientKeyOf('2001:db8:1:2:bbbb::9'))
    expect(clientKeyOf('2001:db8:1:2::1')).not.toBe(clientKeyOf('2001:db8:1:3::1'))
    expect(clientKeyOf(`::ffff:${TEST_IPS.PRIVATE_10}`)).toBe(TEST_IPS.PRIVATE_10)
    expect(clientKeyOf(undefined)).toBe(UNKNOWN_CLIENT)
  })

  it('shares one allowance across a /64 in the resolver', async () => {
    const queries = controlledQueries()
    const resolver = resolverWith({ startQuery: queries.start, maxPerClient: 1 })

    void resolver('a.example.test', '2001:db8:1:2::1')
    void resolver('b.example.test', '2001:db8:1:2::2')
    await flush()
    expect(queries.pending.map((entry) => entry.hostname)).toEqual(['a.example.test'])
  })
})

describe('replayLookup', () => {
  const lookup = replayLookup([TEST_IPS.PRIVATE_10, TEST_IPS.DOCUMENTATION_V6])

  const call = (options: { all?: boolean; family?: number }): Promise<unknown[]> =>
    new Promise((resolve) => {
      lookup('name.example.test', options, (error, address, family) => {
        resolve([error, address, family])
      })
    })

  it('answers every address for an all-addresses lookup (happy eyeballs)', async () => {
    const [error, addresses] = await call({ all: true })
    expect(error).toBeNull()
    expect(addresses as LookupAddress[]).toEqual([
      { address: TEST_IPS.PRIVATE_10, family: 4 },
      { address: TEST_IPS.DOCUMENTATION_V6, family: 6 }
    ])
  })

  it('answers the first address of the wanted family', async () => {
    expect(await call({ family: 6 })).toEqual([null, TEST_IPS.DOCUMENTATION_V6, 6])
    expect(await call({})).toEqual([null, TEST_IPS.PRIVATE_10, 4])
  })

  it('fails like getaddrinfo when no address of the family is known', async () => {
    const error = await new Promise<unknown>((resolve) => {
      replayLookup([TEST_IPS.PRIVATE_10])('name.example.test', { family: 6 }, (failure) => {
        resolve(failure)
      })
    })
    expect(error).toMatchObject({ code: 'ENOTFOUND' })
  })
})
