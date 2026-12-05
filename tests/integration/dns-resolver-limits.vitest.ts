// tests/integration/dns-resolver-limits.vitest.ts
// Name lookups of logins against a fake DNS server on 127.0.0.1.
//
// getaddrinfo (dns.lookup) runs on at most half of libuv's 4-thread pool,
// 2 threads, and cannot be cancelled; the mocked lookup below models that.
// Names are resolved with c-ares, which is not on the pool, so one client
// holding slow names must not delay or refuse anyone else. dns.lookup is
// only the fallback for names c-ares says do not exist, and it never takes
// more than one pool thread.

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import * as dnsPromises from 'node:dns/promises'
import { Client as SSH2Client } from 'ssh2'
import { PassThrough } from 'node:stream'
import { SSHServiceImpl } from '../../app/services/ssh/ssh-service.js'
import type { SSHConfig } from '../../app/services/interfaces.js'
import { createBoundedResolver } from '../../app/ssh/bounded-resolver.js'
import { startCaresQuery } from '../../app/ssh/cares-query.js'
import { createSessionId } from '../../app/types/branded.js'
import { TEST_IPS, TEST_PASSWORD, TEST_SSH, TEST_SUBNETS, TEST_USERNAME } from '../test-constants.js'
import { createMockDependencies, createMockStore } from '../test-utils.js'
import { startFakeDnsServer, type FakeDnsEntry, type FakeDnsServer } from '../fake-dns-server.js'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn()
}))

vi.mock('ssh2', () => ({
  Client: vi.fn(function () {
    return { connect: vi.fn(), on: vi.fn(), once: vi.fn(), end: vi.fn() }
  })
}))

const LOOKUP_THREADS = 2
const SLOW_LOOKUP_MS = 5000
const SLOW_SUFFIX = '.slow.test'
const GOOD_NAME = 'login-target.test'
const HOSTS_ONLY_NAME = 'hosts-only.test'
const ATTACKER = '198.51.100.7'
const VICTIMS = ['203.0.113.9', '203.0.113.10']
const LOGINS_PER_VICTIM = 4
const FAST_LOGIN_MS = 1000

const lookupMock = vi.mocked(dnsPromises.lookup) as unknown as Mock

interface LookupPool {
  busy: number
  readonly started: string[]
  readonly waiting: Array<() => void>
}

/** One getaddrinfo call on the modelled pool: holds a thread until it ends. */
const runLookup = (
  pool: LookupPool,
  hostname: string,
  settle: (error: Error | null) => void
): void => {
  pool.busy += 1
  pool.started.push(hostname)
  const slow = hostname.endsWith(SLOW_SUFFIX)
  setTimeout(() => {
    pool.busy -= 1
    pool.waiting.shift()?.()
    settle(slow ? new Error(`getaddrinfo EAI_AGAIN ${hostname}`) : null)
  }, slow ? SLOW_LOOKUP_MS : 5)
}

/** getaddrinfo on libuv's pool: 2 at a time, FIFO, never cancelled. */
const installLookupPool = (): LookupPool => {
  const pool: LookupPool = { busy: 0, started: [], waiting: [] }
  lookupMock.mockImplementation((hostname: string) =>
    new Promise((resolve, reject) => {
      const settle = (error: Error | null): void => {
        if (error === null) {
          resolve([{ address: TEST_IPS.PRIVATE_10, family: 4 }])
          return
        }
        reject(error)
      }
      if (pool.busy < LOOKUP_THREADS) {
        runLookup(pool, hostname, settle)
        return
      }
      pool.waiting.push(() => {
        runLookup(pool, hostname, settle)
      })
    }))
  return pool
}

const zone = (name: string): FakeDnsEntry | undefined => {
  if (name.endsWith(SLOW_SUFFIX)) {
    return { kind: 'silent' }
  }
  if (name === GOOD_NAME) {
    return { kind: 'answer', ipv4: [TEST_IPS.PRIVATE_10] }
  }
  return undefined
}

let sessionCounter = 0

const loginTo = (host: string, clientKey: string): SSHConfig => {
  sessionCounter += 1
  return {
    sessionId: createSessionId(`dns-${clientKey}-${host}-${sessionCounter}`),
    host,
    port: TEST_SSH.PORT,
    username: TEST_USERNAME,
    password: TEST_PASSWORD,
    clientKey
  }
}

describe('login name lookups against a slow name server', () => {
  let server: FakeDnsServer
  let connected: string[]

  beforeEach(async () => {
    lookupMock.mockReset()
    server = await startFakeDnsServer(zone)
    connected = []
    ;(SSH2Client as unknown as Mock).mockImplementation(function () {
      return {
        connect: vi.fn((options: { host: string }) => {
          connected.push(options.host)
        }),
        on: vi.fn(),
        once: vi.fn(),
        end: vi.fn()
      }
    })
  })

  afterEach(async () => {
    await server.close()
  })

  const buildService = (): SSHServiceImpl => {
    const deps = createMockDependencies()
    deps.config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    deps.config.ssh.readyTimeout = 200
    deps.connectSocket = vi.fn(() => new PassThrough())
    deps.resolveHost = createBoundedResolver({
      servers: [server.address],
      attemptTimeoutMs: 1000,
      tries: 1,
      timeoutMs: 3000
    })
    return new SSHServiceImpl(deps, createMockStore())
  }

  it('one client holding slow names neither delays nor refuses other clients', async () => {
    installLookupPool()
    const service = buildService()

    // The attacker keeps its slow names going for the whole test
    const attack = Array.from({ length: 6 }, (_unused, i) =>
      service.connect(loginTo(`x${i}${SLOW_SUFFIX}`, ATTACKER)))

    const victimRuns = VICTIMS.map(async (victim) => {
      const outcomes: Array<{ ok: boolean; ms: number }> = []
      for (let i = 0; i < LOGINS_PER_VICTIM; i++) {
        const started = Date.now()
        // Fails with the mocked ssh2's connect timeout; the lookup is what is measured
        const before = connected.length
        void service.connect(loginTo(GOOD_NAME, victim))
        await vi.waitFor(() => {
          expect(connected.length).toBeGreaterThan(before)
        }, { timeout: FAST_LOGIN_MS * 4 })
        outcomes.push({ ok: true, ms: Date.now() - started })
      }
      return outcomes
    })

    const results = (await Promise.all(victimRuns)).flat()
    expect(results).toHaveLength(VICTIMS.length * LOGINS_PER_VICTIM)
    for (const outcome of results) {
      expect(outcome.ms).toBeLessThan(FAST_LOGIN_MS)
    }

    // The attacker's own names never resolved: it only held its own allowance
    const attackResults = await Promise.all(attack)
    for (const result of attackResults) {
      expect(result.ok).toBe(false)
    }
  }, 15_000)

  it('gives up a slow name at the deadline and frees the slot at once', async () => {
    installLookupPool()
    const resolver = createBoundedResolver({
      servers: [server.address],
      attemptTimeoutMs: 1000,
      tries: 3,
      timeoutMs: 300,
      maxPerClient: 1
    })

    const started = Date.now()
    const first = await resolver(`a${SLOW_SUFFIX}`, ATTACKER)
    expect(first.ok).toBe(false)
    expect(first.ok ? '' : first.error.message).toContain('lookup timed out')
    expect(Date.now() - started).toBeLessThan(1500)

    // c-ares cancelled the query: the client's single slot is free again
    const second = await resolver(GOOD_NAME, ATTACKER)
    expect(second.ok).toBe(true)
  })

  it('falls back to dns.lookup for a name the server does not know; others wait their turn', async () => {
    let finishFallback: (() => void) | undefined
    const lookup = vi.fn((hostname: string) =>
      new Promise<{ ok: true; value: { hostname: string; addresses: string[] } }>((resolve) => {
        finishFallback = () => {
          resolve({ ok: true, value: { hostname, addresses: [TEST_IPS.LOCALHOST] } })
        }
      }))
    const resolver = createBoundedResolver({
      servers: [server.address],
      attemptTimeoutMs: 1000,
      tries: 1,
      timeoutMs: 3000,
      fallbackMaxInFlight: 1,
      lookup
    })

    const pending = resolver(HOSTS_ONLY_NAME, VICTIMS[0])
    await vi.waitFor(() => {
      expect(lookup).toHaveBeenCalledTimes(1)
    })

    // The fallback is in use: another client's unknown name waits its turn
    const other = resolver('other-hosts-only.test', VICTIMS[1])
    // Names the server knows are not affected
    expect((await resolver(GOOD_NAME, VICTIMS[1])).ok).toBe(true)
    expect(lookup).toHaveBeenCalledTimes(1)

    finishFallback?.()
    const result = await pending
    expect(result.ok ? result.value.addresses : []).toEqual([TEST_IPS.LOCALHOST])
    await vi.waitFor(() => {
      expect(lookup).toHaveBeenCalledTimes(2)
    })
    finishFallback?.()
    expect((await other).ok).toBe(true)
    expect(server.queries).toContain(HOSTS_ONLY_NAME)
  })

  it('queries A and AAAA with c-ares, IPv4 first, and tells "no such name" apart', async () => {
    const dual = await startFakeDnsServer((name) =>
      name === 'dual.test'
        ? { kind: 'answer', ipv4: [TEST_IPS.PRIVATE_10], ipv6: [TEST_IPS.DOCUMENTATION_V6] }
        : zone(name))
    try {
      const options = { attemptTimeoutMs: 1000, tries: 1, servers: [dual.address] }
      expect(await startCaresQuery('dual.test', options).result).toEqual({
        ok: true,
        value: [TEST_IPS.PRIVATE_10, TEST_IPS.DOCUMENTATION_V6]
      })
      expect(await startCaresQuery(GOOD_NAME, options).result).toEqual({
        ok: true,
        value: [TEST_IPS.PRIVATE_10]
      })
      expect(await startCaresQuery('unknown.test', options).result).toEqual({
        ok: false,
        error: { kind: 'not-found' }
      })
    } finally {
      await dual.close()
    }
  })

  it('still resolves names only /etc/hosts knows, such as localhost', async () => {
    const actual = await vi.importActual<typeof dnsPromises>('node:dns/promises')
    lookupMock.mockImplementation(actual.lookup)
    const resolver = createBoundedResolver({ servers: [server.address], tries: 1, attemptTimeoutMs: 1000 })

    const result = await resolver('localhost', VICTIMS[0])

    expect(result.ok).toBe(true)
    const addresses = result.ok ? result.value.addresses : []
    expect(addresses.some((address) => address === TEST_IPS.LOCALHOST || address === '::1')).toBe(true)
  })
})
