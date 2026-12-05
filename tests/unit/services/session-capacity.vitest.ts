// tests/unit/services/session-capacity.vitest.ts
// Session slots: capacity derived from the memory limit or set in config,
// slots taken and given back, refusal records once per interval, config.

import { describe, expect, it } from 'vitest'
import {
  SessionSlots,
  resolveSessionCapacity,
  resolveSessionsPerClient,
  resolveSessionReserveBytes
} from '../../../app/services/session-capacity.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ConfigSchema } from '../../../app/schemas/config-schema.js'

const MIB = 1024 * 1024
const GIB = 1024 * MIB

describe('resolveSessionCapacity', () => {
  it('derives 60% of the memory limit at 4 MiB per session by default', () => {
    const config = createCompleteDefaultConfig()
    expect(resolveSessionReserveBytes(config)).toBe(4 * MIB)
    expect(resolveSessionCapacity(config, 512 * MIB)).toBe(76)
    expect(resolveSessionCapacity(config, GIB)).toBe(153)
    expect(resolveSessionCapacity(config, 2 * GIB)).toBe(307)
    expect(resolveSessionCapacity(config, 4 * GIB)).toBe(614)
  })

  it('uses ssh.maxSessions when set, and the reserve when given', () => {
    expect(resolveSessionCapacity({ ssh: { maxSessions: 500 } }, GIB)).toBe(500)
    expect(resolveSessionCapacity({ ssh: { maxSessions: 0, sessionReserveBytes: 2 * MIB } }, GIB)).toBe(307)
    expect(resolveSessionCapacity({ ssh: {} }, MIB)).toBe(1)
  })
})

describe('resolveSessionsPerClient', () => {
  it('derives max(8, ceil(slots / 8)), or takes ssh.maxSessionsPerClient', () => {
    expect(resolveSessionsPerClient({}, 76)).toBe(10)
    expect(resolveSessionsPerClient({}, 153)).toBe(20)
    expect(resolveSessionsPerClient({}, 614)).toBe(77)
    expect(resolveSessionsPerClient({}, 20)).toBe(8)
    expect(resolveSessionsPerClient({ ssh: { maxSessionsPerClient: 3 } }, 153)).toBe(3)
  })
})

describe('SessionSlots', () => {
  it('refuses past capacity, and a slot given back counts once', () => {
    const slots = new SessionSlots(2)
    const a = slots.acquire('x')
    const b = slots.acquire('y')
    expect(a.ok && b.ok).toBe(true)
    expect(slots.acquire('z')).toEqual({ ok: false, error: 'sessions' })
    if (a.ok) {
      a.value()
      a.value()
    }
    expect(slots.inUse()).toBe(1)
    expect(slots.heldBy('x')).toBe(0)
    expect(slots.acquire('z').ok).toBe(true)
  })

  it('caps one client address, unless the cap is skipped for it', () => {
    const slots = new SessionSlots(10, 2)
    expect(slots.acquire('a').ok).toBe(true)
    expect(slots.acquire('a').ok).toBe(true)
    expect(slots.check('a')).toEqual({ ok: false, error: 'sessions_per_client' })
    expect(slots.acquire('a')).toEqual({ ok: false, error: 'sessions_per_client' })
    expect(slots.acquire('b').ok).toBe(true)
    // A peer that looks like a proxy, with http.trustProxy unset
    expect(slots.acquire('a', false).ok).toBe(true)
    expect(slots.heldBy('a')).toBe(3)
  })

  it('reports refusals of each kind at most once per interval, with the count since', () => {
    const slots = new SessionSlots(0, 0, 10_000)
    expect(slots.noteRefused('sessions', 0)).toBe(1)
    for (let t = 1; t < 100; t++) {
      expect(slots.noteRefused('sessions', t * 50)).toBeNull()
    }
    expect(slots.noteRefused('sessions', 10_000)).toBe(100)
    expect(slots.noteRefused('sessions_per_client', 5)).toBe(1)
  })
})

describe('session capacity config', () => {
  it('maps its environment variables and validates them', () => {
    expect(
      mapEnvironmentVariables({
        WEBSSH2_SSH_MAX_SESSIONS: '400',
        WEBSSH2_SSH_SESSION_RESERVE_BYTES: '3145728',
        WEBSSH2_SSH_MAX_SESSIONS_PER_CLIENT: '12'
      })
    ).toMatchObject({ ssh: { maxSessions: 400, sessionReserveBytes: 3 * MIB, maxSessionsPerClient: 12 } })
    const config = createCompleteDefaultConfig()
    expect(config.ssh.maxSessions).toBe(0)
    expect(config.ssh.maxSessionsPerClient).toBe(0)
    expect(ConfigSchema.safeParse({ ...config, ssh: { ...config.ssh, maxSessions: -1 } }).success).toBe(false)
    expect(ConfigSchema.safeParse({ ...config, ssh: { ...config.ssh, sessionReserveBytes: 1024 } }).success).toBe(false)
  })
})
