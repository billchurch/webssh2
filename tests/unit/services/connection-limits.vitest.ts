// tests/unit/services/connection-limits.vitest.ts
// Connection limits: the decision, the ledger's counts, the Engine.IO
// admission (check, slot per connection, refusal logging) and config.

import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import {
  ConnectionLedger,
  decideConnection,
  resolveConnectionLimits
} from '../../../app/services/connection-limits.js'
import {
  createConnectionAdmission,
  perClientCapApplies,
  type EngineConnection,
  type EngineServerLike
} from '../../../app/socket/adapters/connection-admission.js'
import type { StructuredLogger } from '../../../app/logging/structured-logger.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ConfigSchema } from '../../../app/schemas/config-schema.js'
import { ok } from '../../../app/utils/result.js'
import { isLocalOrPrivateAddress } from '../../../app/utils/client-key.js'
import { TEST_IPS, TEST_NETWORK } from '../../test-constants.js'

const LIMITS = { maxPerClient: 2, maxTotal: 3 }

describe('decideConnection', () => {
  it('refuses at the total first, then at the per-client cap', () => {
    expect(decideConnection({ client: 0, total: 2 }, LIMITS).ok).toBe(true)
    expect(decideConnection({ client: 0, total: 3 }, LIMITS)).toEqual({ ok: false, error: 'connections_total' })
    expect(decideConnection({ client: 2, total: 2 }, LIMITS)).toEqual({ ok: false, error: 'connections_per_client' })
  })
})

describe('ConnectionLedger', () => {
  it('counts per client and in total, and a release counts once', () => {
    const ledger = new ConnectionLedger(LIMITS)
    const a1 = ledger.acquire('a')
    const a2 = ledger.acquire('a')
    expect(a1.ok && a2.ok).toBe(true)
    expect(ledger.acquire('a')).toEqual({ ok: false, error: 'connections_per_client' })
    expect(ledger.acquire('b').ok).toBe(true)
    expect(ledger.acquire('c')).toEqual({ ok: false, error: 'connections_total' })
    if (a1.ok) {
      a1.value()
      a1.value()
    }
    expect(ledger.total()).toBe(2)
    expect(ledger.heldBy('a')).toBe(1)
    expect(ledger.check('c').ok).toBe(true)
  })
})

type LogCall = Parameters<StructuredLogger['warn']>[0]

function stubLogger(): { logger: StructuredLogger; warnings: LogCall[] } {
  const warnings: LogCall[] = []
  const logger = {
    warn: (entry: LogCall) => {
      warnings.push(entry)
      return ok(undefined)
    }
  } as unknown as StructuredLogger
  return { logger, warnings }
}

const requestFrom = (address: string, forwardedFor?: string): IncomingMessage =>
  ({
    socket: { remoteAddress: address },
    headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }
  }) as unknown as IncomingMessage

class FakeConnection extends EventEmitter implements EngineConnection {
  readonly close = vi.fn()
  constructor(readonly request: IncomingMessage) {
    super()
  }
}

class FakeEngine extends EventEmitter implements EngineServerLike {}

describe('createConnectionAdmission', () => {
  it('holds a slot per connection until it closes, and closes one past the cap', () => {
    const ledger = new ConnectionLedger({ maxPerClient: 1, maxTotal: 10 })
    const { logger } = stubLogger()
    const admission = createConnectionAdmission({ ledger, http: {}, logger })
    const engine = new FakeEngine()
    admission.attach(engine)
    const request = requestFrom(TEST_NETWORK.CLIENT_CONTEXT_IP)

    expect(admission.check(request)).toBe(true)
    const first = new FakeConnection(request)
    engine.emit('connection', first)
    expect(admission.check(request)).toBe(false)

    // A handshake that passed the check while another took the last slot
    const raced = new FakeConnection(request)
    engine.emit('connection', raced)
    expect(raced.close).toHaveBeenCalledTimes(1)
    expect(ledger.total()).toBe(1)

    first.emit('close')
    expect(ledger.total()).toBe(0)
    expect(admission.check(request)).toBe(true)
  })

  it('ignores X-Forwarded-For unless the peer is a trusted proxy', () => {
    const ledger = new ConnectionLedger({ maxPerClient: 1, maxTotal: 10 })
    const { logger } = stubLogger()
    const admission = createConnectionAdmission({ ledger, http: {}, logger })
    const engine = new FakeEngine()
    admission.attach(engine)
    engine.emit('connection', new FakeConnection(requestFrom(TEST_NETWORK.CLIENT_CONTEXT_IP, TEST_NETWORK.FORWARDED_IP)))
    expect(admission.check(requestFrom(TEST_NETWORK.CLIENT_CONTEXT_IP, TEST_NETWORK.HANDSHAKE_IP))).toBe(false)

    const trusting = createConnectionAdmission({
      ledger: new ConnectionLedger({ maxPerClient: 1, maxTotal: 10 }),
      http: { trustProxy: [TEST_NETWORK.LOOPBACK_IP] },
      logger
    })
    const trustingEngine = new FakeEngine()
    trusting.attach(trustingEngine)
    trustingEngine.emit('connection', new FakeConnection(requestFrom(TEST_NETWORK.LOOPBACK_IP, TEST_NETWORK.FORWARDED_IP)))
    expect(trusting.check(requestFrom(TEST_NETWORK.LOOPBACK_IP, TEST_NETWORK.HANDSHAKE_IP))).toBe(true)
    expect(trusting.check(requestFrom(TEST_NETWORK.LOOPBACK_IP, TEST_NETWORK.FORWARDED_IP))).toBe(false)
  })

  it('logs refusals once per interval per limit, with the count refused since', () => {
    const ledger = new ConnectionLedger({ maxPerClient: 1, maxTotal: 10 })
    const { logger, warnings } = stubLogger()
    const clock = { now: 0 }
    const admission = createConnectionAdmission({ ledger, http: {}, logger, now: () => clock.now, logIntervalMs: 10_000 })
    const engine = new FakeEngine()
    admission.attach(engine)
    const request = requestFrom(TEST_NETWORK.CLIENT_CONTEXT_IP)
    engine.emit('connection', new FakeConnection(request))

    for (let i = 0; i < 100; i++) {
      admission.check(request)
      clock.now += 50
    }
    expect(warnings).toHaveLength(1)
    clock.now = 10_000
    admission.check(request)
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toMatchObject({
      event: 'socket_limit',
      context: { reason: 'connections_per_client', clientIp: TEST_NETWORK.CLIENT_CONTEXT_IP },
      data: { limit: 'connections_per_client', refused: 1, open_total: 1 }
    })
    expect(warnings[1]).toMatchObject({ data: { refused: 100 } })
  })
})

describe('a peer that looks like a proxy, with http.trustProxy unset', () => {
  it('classifies loopback, private, ULA and link-local addresses, plain or IPv4-mapped', () => {
    for (const address of [
      TEST_NETWORK.LOOPBACK_IP,
      TEST_IPS.PRIVATE_10,
      TEST_IPS.PRIVATE_172,
      TEST_IPS.PRIVATE_192,
      `::ffff:${TEST_IPS.PRIVATE_10}`,
      TEST_IPS.LOCALHOST_V6,
      TEST_IPS.UNIQUE_LOCAL_V6,
      TEST_IPS.LINK_LOCAL_V6_ZONE
    ]) {
      expect(isLocalOrPrivateAddress(address)).toBe(true)
    }
    for (const address of [
      TEST_NETWORK.FORWARDED_IP,
      `::ffff:${TEST_NETWORK.FORWARDED_IP}`,
      TEST_IPS.DOCUMENTATION_V6,
      'nonsense'
    ]) {
      expect(isLocalOrPrivateAddress(address)).toBe(false)
    }
  })

  it('applies the per-client cap to public peers, and to every peer once trustProxy is set', () => {
    expect(perClientCapApplies(TEST_NETWORK.FORWARDED_IP, undefined)).toBe(true)
    expect(perClientCapApplies(TEST_NETWORK.LOOPBACK_IP, undefined)).toBe(false)
    expect(perClientCapApplies(TEST_IPS.PRIVATE_10, false)).toBe(false)
    expect(perClientCapApplies(TEST_NETWORK.LOOPBACK_IP, ['loopback'])).toBe(true)
  })

  it('skips the per-client cap, keeps the total, and warns once', () => {
    const ledger = new ConnectionLedger({ maxPerClient: 1, maxTotal: 3 })
    const { logger, warnings } = stubLogger()
    const admission = createConnectionAdmission({ ledger, http: {}, logger })
    const engine = new FakeEngine()
    admission.attach(engine)
    const request = requestFrom(TEST_IPS.PRIVATE_10)

    // Before: the second connection from the proxy's address was refused
    for (let i = 0; i < 3; i++) {
      expect(admission.check(request)).toBe(true)
      engine.emit('connection', new FakeConnection(request))
    }
    expect(ledger.total()).toBe(3)
    expect(admission.check(request)).toBe(false)

    const posture = warnings.filter((entry) => entry.event === 'security_posture')
    expect(posture).toHaveLength(1)
    expect(posture[0]).toMatchObject({
      context: { reason: 'socket_per_client_limit_off' },
      data: { configKey: 'http.trustProxy' }
    })
    expect(warnings.at(-1)).toMatchObject({ event: 'socket_limit', data: { limit: 'connections_total' } })

    // A public peer keeps the cap
    const publicRequest = requestFrom(TEST_NETWORK.FORWARDED_IP)
    const roomy = createConnectionAdmission({ ledger: new ConnectionLedger({ maxPerClient: 1, maxTotal: 3 }), http: {}, logger })
    const roomyEngine = new FakeEngine()
    roomy.attach(roomyEngine)
    roomyEngine.emit('connection', new FakeConnection(publicRequest))
    expect(roomy.check(publicRequest)).toBe(false)
  })
})

describe('connection limit config', () => {
  it('defaults to 32 per client and 2000 in total, and maps its environment variables', () => {
    expect(resolveConnectionLimits(createCompleteDefaultConfig())).toEqual({ maxPerClient: 32, maxTotal: 2000 })
    expect(
      mapEnvironmentVariables({
        WEBSSH2_SSH_MAX_SOCKETS_PER_CLIENT: '64',
        WEBSSH2_SSH_MAX_TOTAL_SOCKETS: '5000'
      })
    ).toMatchObject({ ssh: { maxSocketsPerClient: 64, maxTotalSockets: 5000 } })
  })

  it('rejects values that are not positive integers', () => {
    const config = createCompleteDefaultConfig()
    expect(ConfigSchema.safeParse({ ...config, ssh: { ...config.ssh, maxSocketsPerClient: 0 } }).success).toBe(false)
    expect(ConfigSchema.safeParse({ ...config, ssh: { ...config.ssh, maxTotalSockets: 1.5 } }).success).toBe(false)
  })
})
