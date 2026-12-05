// tests/unit/middleware/ephemeral-session-store.vitest.ts
// Expiry, entry-cap and pool behavior of the in-memory session store.

import { describe, it, expect } from 'vitest'
import type { SessionData } from 'express-session'
import { EphemeralSessionStore } from '../../../app/middleware/ephemeral-session-store.js'
import { TEST_IPS } from '../../test-constants.js'

const HOUR_MS = 3_600_000

// An established session: an SSH login succeeded with it
const sessionExpiringAt = (expires: Date | string | undefined, maxAge?: number): SessionData =>
  ({
    cookie: { originalMaxAge: maxAge ?? null, maxAge, expires, path: '/', httpOnly: true },
    sshLoginVerified: true,
  }) as unknown as SessionData

// A provisional session: credentials stored but never used for a login
const provisionalSession = (expires: Date, extra: Record<string, unknown> = {}): SessionData =>
  ({
    cookie: { originalMaxAge: null, expires, path: '/', httpOnly: true },
    sshCredentials: { username: 'u', password: 'p', host: 'h', port: 22 },
    ...extra,
  }) as unknown as SessionData

const getSession = (store: EphemeralSessionStore, id: string): Promise<SessionData | null | undefined> =>
  new Promise((resolve, reject) => {
    store.get(id, (error, data) => {
      if (error instanceof Error) {
        reject(error)
        return
      }
      resolve(data)
    })
  })

const setSession = (store: EphemeralSessionStore, id: string, data: SessionData): Promise<void> =>
  new Promise((resolve) => {
    store.set(id, data, () => {
      resolve()
    })
  })

const storeLength = (store: EphemeralSessionStore): Promise<number> =>
  new Promise((resolve) => {
    store.length((_error, length) => {
      resolve(length ?? 0)
    })
  })

const createStore = (clock: { now: number }, maxSessions?: number): EphemeralSessionStore =>
  new EphemeralSessionStore({
    cleanupIntervalMs: 0,
    now: () => clock.now,
    ...(maxSessions === undefined ? {} : { maxSessions }),
  })

describe('EphemeralSessionStore expiry', () => {
  it('returns a session before its cookie expires and drops it afterwards', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock)
    await setSession(store, 'a', sessionExpiringAt(new Date(clock.now + HOUR_MS), HOUR_MS))

    clock.now += HOUR_MS - 1
    expect(await getSession(store, 'a')).toBeDefined()

    clock.now += 1
    expect(await getSession(store, 'a')).toBeUndefined()
    expect(await storeLength(store)).toBe(0)
  })

  it('honors an ISO-string expiry (cookie round-tripped through JSON)', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock)
    await setSession(store, 'a', sessionExpiringAt(new Date(clock.now + 500).toISOString()))

    clock.now += 500
    expect(await getSession(store, 'a')).toBeUndefined()
  })

  it('falls back to maxAge when the cookie has no absolute expiry', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock)
    await setSession(store, 'a', sessionExpiringAt(undefined, 1000))

    clock.now += 999
    expect(await getSession(store, 'a')).toBeDefined()
    clock.now += 1
    expect(await getSession(store, 'a')).toBeUndefined()
  })

  it('extends expiry on touch', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock)
    await setSession(store, 'a', sessionExpiringAt(new Date(clock.now + 1000)))

    clock.now += 900
    await new Promise<void>((resolve) => {
      store.touch('a', sessionExpiringAt(new Date(clock.now + 1000)), resolve)
    })

    clock.now += 900
    expect(await getSession(store, 'a')).toBeDefined()
  })

  it('removes expired sessions on the cleanup interval', async () => {
    const clock = { now: 1_000_000 }
    const store = new EphemeralSessionStore({ cleanupIntervalMs: 5, now: () => clock.now })
    await setSession(store, 'a', sessionExpiringAt(new Date(clock.now + 10)))
    await setSession(store, 'b', sessionExpiringAt(new Date(clock.now + HOUR_MS)))

    clock.now += 10
    await new Promise((resolve) => setTimeout(resolve, 20))

    // `all` would also prune lazily; read the pool counters so this pins the timer.
    expect(store.stats().established.count).toBe(1)
    expect(await getSession(store, 'b')).toBeDefined()
  })
})

describe('EphemeralSessionStore entry cap', () => {
  it('evicts the oldest session first once the cap is reached', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock, 2)
    const data = sessionExpiringAt(new Date(clock.now + HOUR_MS))

    await setSession(store, 'a', data)
    await setSession(store, 'b', data)
    await setSession(store, 'c', data)

    expect(await getSession(store, 'a')).toBeUndefined()
    expect(await getSession(store, 'b')).toBeDefined()
    expect(await getSession(store, 'c')).toBeDefined()
    expect(await storeLength(store)).toBe(2)
  })

  it('treats a re-saved session as most recent', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock, 2)
    const data = sessionExpiringAt(new Date(clock.now + HOUR_MS))

    await setSession(store, 'a', data)
    await setSession(store, 'b', data)
    await setSession(store, 'a', data)
    await setSession(store, 'c', data)

    expect(await getSession(store, 'a')).toBeDefined()
    expect(await getSession(store, 'b')).toBeUndefined()
    expect(await getSession(store, 'c')).toBeDefined()
  })

  it('caps sessions that carry no expiry', async () => {
    const clock = { now: 1_000_000 }
    const store = createStore(clock, 3)
    for (let i = 0; i < 50; i++) {
      await setSession(store, `s${i}`, sessionExpiringAt(undefined))
    }

    expect(await storeLength(store)).toBe(3)
    expect(await getSession(store, 's49')).toBeDefined()
    expect(await getSession(store, 's46')).toBeUndefined()
  })
})

describe('EphemeralSessionStore pools', () => {
  const MINUTE_MS = 60_000

  const poolStore = (clock: { now: number }): EphemeralSessionStore =>
    new EphemeralSessionStore({
      cleanupIntervalMs: 0,
      now: () => clock.now,
      limits: {
        maxEstablishedSessions: 5,
        maxProvisionalSessions: 3,
        maxProvisionalBytes: 4096,
        maxSessionBytes: 2048,
        provisionalTtlMs: 10 * MINUTE_MS,
      },
    })

  it('never evicts established sessions to make room for provisional ones', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    await setSession(store, 'victim', sessionExpiringAt(new Date(clock.now + HOUR_MS)))

    for (let i = 0; i < 100; i++) {
      await setSession(store, `flood${i}`, provisionalSession(new Date(clock.now + HOUR_MS)))
    }

    expect(await getSession(store, 'victim')).toBeDefined()
    expect(store.stats().provisional.count).toBe(3)
    expect(await getSession(store, 'flood99')).toBeDefined()
    expect(await getSession(store, 'flood0')).toBeUndefined()
  })

  it('expires provisional sessions after the provisional lifetime, not the cookie lifetime', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    await setSession(store, 'p', provisionalSession(new Date(clock.now + HOUR_MS)))

    clock.now += 10 * MINUTE_MS - 1
    expect(await getSession(store, 'p')).toBeDefined()
    clock.now += 1
    expect(await getSession(store, 'p')).toBeUndefined()
  })

  it('keeps a provisional session no longer than its cookie', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    await setSession(store, 'p', provisionalSession(new Date(clock.now + MINUTE_MS)))

    clock.now += MINUTE_MS
    expect(await getSession(store, 'p')).toBeUndefined()
  })

  it('moves a session to the established pool once it is marked', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    const expires = new Date(clock.now + HOUR_MS)
    await setSession(store, 's', provisionalSession(expires))
    await setSession(store, 's', provisionalSession(expires, { sshLoginVerified: true }))

    expect(store.stats()).toMatchObject({
      established: { count: 1 },
      provisional: { count: 0, bytes: 0 },
    })
    clock.now += 30 * MINUTE_MS
    expect(await getSession(store, 's')).toBeDefined()
  })

  it('does not store a session larger than the per-session limit and drops its old copy', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    const expires = new Date(clock.now + HOUR_MS)
    await setSession(store, 's', provisionalSession(expires))
    await setSession(store, 's', provisionalSession(expires, { junk: 'A'.repeat(4096) }))

    expect(await getSession(store, 's')).toBeUndefined()
    expect(store.stats().provisional).toEqual({ count: 0, bytes: 0 })
  })

  it('evicts the oldest provisional sessions to stay within the byte budget', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    const expires = new Date(clock.now + HOUR_MS)
    for (let i = 0; i < 3; i++) {
      await setSession(store, `big${i}`, provisionalSession(expires, { pad: 'A'.repeat(1800) }))
    }

    expect(store.stats().provisional.bytes).toBeLessThanOrEqual(4096)
    expect(store.stats().provisional.count).toBe(2)
    expect(await getSession(store, 'big0')).toBeUndefined()
    expect(await getSession(store, 'big2')).toBeDefined()
  })

  it('keeps a touched provisional session on the provisional lifetime', async () => {
    const clock = { now: 1_000_000 }
    const store = poolStore(clock)
    await setSession(store, 'p', provisionalSession(new Date(clock.now + HOUR_MS)))

    clock.now += 9 * MINUTE_MS
    await new Promise<void>((resolve) => {
      store.touch('p', provisionalSession(new Date(clock.now + HOUR_MS)), resolve)
    })
    clock.now += 9 * MINUTE_MS
    expect(await getSession(store, 'p')).toBeDefined()
    clock.now += MINUTE_MS
    expect(await getSession(store, 'p')).toBeUndefined()
  })
})

const establishedFrom = (client: string | undefined, expires: Date, padding = 0): SessionData =>
  ({
    ...sessionExpiringAt(expires),
    ...(client === undefined ? {} : { sshLoginClient: client }),
    ...(padding > 0 ? { pad: 'x'.repeat(padding) } : {}),
  })

const capStore = (clock: { now: number }): EphemeralSessionStore =>
  new EphemeralSessionStore({
    cleanupIntervalMs: 0,
    now: () => clock.now,
    limits: { maxEstablishedSessions: 10, maxEstablishedPerClient: 3, maxEstablishedBytesPerClient: 4096 },
  })

describe('EphemeralSessionStore per-client cap', () => {
  it("evicts a client's own oldest session, never another client's", async () => {
    const clock = { now: 1_000_000 }
    const store = capStore(clock)
    const expires = new Date(clock.now + HOUR_MS)
    await setSession(store, 'victim', establishedFrom(TEST_IPS.PRIVATE_10, expires))
    for (let i = 0; i < 20; i++) {
      await setSession(store, `attacker${i}`, establishedFrom(TEST_IPS.PRIVATE_192, expires))
    }

    expect(await getSession(store, 'victim')).toBeDefined()
    expect(store.stats().established.count).toBe(4)
    expect(await getSession(store, 'attacker19')).toBeDefined()
    expect(await getSession(store, 'attacker16')).toBeUndefined()
  })

  it("caps the size of one client's sessions", async () => {
    const clock = { now: 1_000_000 }
    const store = capStore(clock)
    const expires = new Date(clock.now + HOUR_MS)
    await setSession(store, 'big0', establishedFrom(TEST_IPS.PRIVATE_192, expires, 1500))
    await setSession(store, 'big1', establishedFrom(TEST_IPS.PRIVATE_192, expires, 1500))
    await setSession(store, 'big2', establishedFrom(TEST_IPS.PRIVATE_192, expires, 1500))

    expect(await getSession(store, 'big0')).toBeUndefined()
    expect(await getSession(store, 'big2')).toBeDefined()
  })

  it('leaves sessions without a recorded client to the pool limits', async () => {
    const clock = { now: 1_000_000 }
    const store = capStore(clock)
    const expires = new Date(clock.now + HOUR_MS)
    for (let i = 0; i < 8; i++) {
      await setSession(store, `s${i}`, establishedFrom(undefined, expires))
    }
    expect(store.stats().established.count).toBe(8)
  })
})

describe('EphemeralSessionStore per-network cap', () => {
  it('lets the addresses of one /24 together push out only their own sessions', async () => {
    const clock = { now: 1_000_000 }
    const store = new EphemeralSessionStore({
      cleanupIntervalMs: 0,
      now: () => clock.now,
      limits: { maxEstablishedSessions: 20, maxEstablishedPerClient: 5, maxEstablishedPerNetwork: 8 },
    })
    const expires = new Date(clock.now + HOUR_MS)
    await setSession(store, 'victim', establishedFrom(TEST_IPS.PRIVATE_10, expires))
    // Nine addresses in one /24, five sessions each: 45, under each address's share
    const prefix = TEST_IPS.PRIVATE_192.split('.').slice(0, 3).join('.')
    const addresses = Array.from({ length: 9 }, (_, i) => `${prefix}.${String(10 + i)}`)
    for (const address of addresses) {
      for (let i = 0; i < 5; i++) {
        await setSession(store, `${address}-${String(i)}`, establishedFrom(address, expires))
      }
    }

    expect(await getSession(store, 'victim')).toBeDefined()
    expect(store.stats().established.count).toBe(9)
  })
})
