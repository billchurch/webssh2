// tests/unit/services/ssh/algorithm-audit.vitest.ts
// The negotiated-algorithm check against an audit profile, and the
// ssh_algorithms_negotiated event the SSH connection logs on handshake.

import { describe, expect, it, vi } from 'vitest'
import type { Client, NegotiatedAlgorithms } from 'ssh2'
import {
  auditNegotiatedAlgorithms,
  findOutOfProfile,
  normalizeNegotiated
} from '../../../../app/services/ssh/algorithm-audit.js'
import { parseAlgorithmAuditProfile } from '../../../../app/config/algorithm-audit.js'
import { registerConnectionHandlers } from '../../../../app/services/ssh/connection-handlers.js'
import type { ConnectionLogger } from '../../../../app/services/ssh/connection-logger.js'
import type { ConnectionPool } from '../../../../app/services/ssh/connection-pool.js'
import type { SessionStore } from '../../../../app/state/store.js'
import type { SSHConfig, SSHConnection } from '../../../../app/services/interfaces.js'
import type { AlgorithmAuditProfile } from '../../../../app/types/config.js'
import { createConnectionId, createSessionId } from '../../../../app/types/branded.js'
import { TEST_SSH, TEST_USERNAME } from '../../../test-constants.js'

const curve25519Set = (overrides?: Partial<NegotiatedAlgorithms>): NegotiatedAlgorithms => ({
  kex: 'curve25519-sha256',
  serverHostKey: 'ssh-ed25519',
  cs: { cipher: 'chacha20-poly1305@openssh.com', mac: '', compress: 'none', lang: '' },
  sc: { cipher: 'chacha20-poly1305@openssh.com', mac: '', compress: 'none', lang: '' },
  ...overrides
})

const cnsa1Set = (): NegotiatedAlgorithms => ({
  kex: 'ecdh-sha2-nistp384',
  serverHostKey: 'ecdsa-sha2-nistp384',
  cs: { cipher: 'aes256-ctr', mac: 'hmac-sha2-512', compress: 'none', lang: '' },
  sc: { cipher: 'aes256-ctr', mac: 'hmac-sha2-512', compress: 'none', lang: '' }
})

function profile(raw: unknown): AlgorithmAuditProfile {
  const parsed = parseAlgorithmAuditProfile(raw)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return parsed.value
}

describe('normalizeNegotiated', () => {
  it('reports an AEAD cipher MAC as null and omits matching server-to-client values', () => {
    expect(normalizeNegotiated(curve25519Set())).toEqual({
      ok: true,
      value: {
        kex: 'curve25519-sha256',
        serverHostKey: 'ssh-ed25519',
        cipher: 'chacha20-poly1305@openssh.com',
        mac: null,
        compress: 'none'
      }
    })
  })

  it('includes server-to-client values when they differ', () => {
    const negotiated = curve25519Set({
      sc: { cipher: 'aes128-ctr', mac: 'hmac-sha1', compress: 'none', lang: '' }
    })
    const result = normalizeNegotiated(negotiated)
    expect(result.ok && result.value.serverToClient).toEqual({
      cipher: 'aes128-ctr',
      mac: 'hmac-sha1',
      compress: 'none'
    })
  })

  it('fails on a payload without a key exchange', () => {
    expect(normalizeNegotiated(curve25519Set({ kex: '' as NegotiatedAlgorithms['kex'] })).ok).toBe(false)
  })
})

describe('findOutOfProfile', () => {
  it('names every category curve25519 negotiation falls outside cnsa1 in', () => {
    const set = normalizeNegotiated(curve25519Set())
    expect(set.ok && findOutOfProfile(set.value, profile('cnsa1'))).toEqual([
      'kex',
      'serverHostKey',
      'cipher'
    ])
  })

  it('finds nothing for a CNSA 1.0 negotiation under cnsa1', () => {
    const set = normalizeNegotiated(cnsa1Set())
    expect(set.ok && findOutOfProfile(set.value, profile('cnsa1'))).toEqual([])
  })

  it('checks only the categories an explicit profile lists', () => {
    const set = normalizeNegotiated(curve25519Set())
    expect(set.ok && findOutOfProfile(set.value, profile({ kex: ['curve25519-sha256'] }))).toEqual([])
  })

  it('checks the server-to-client direction too', () => {
    const negotiated = cnsa1Set()
    const set = normalizeNegotiated({
      ...negotiated,
      sc: { ...negotiated.sc, mac: 'hmac-sha1' }
    })
    expect(set.ok && findOutOfProfile(set.value, profile('cnsa1'))).toEqual(['mac'])
  })
})

describe('auditNegotiatedAlgorithms', () => {
  it('is info with the negotiated set when no profile is set', () => {
    const result = auditNegotiatedAlgorithms(curve25519Set(), undefined)
    expect(result.ok && result.value.level).toBe('info')
    expect(result.ok && result.value.data['kex']).toBe('curve25519-sha256')
    expect(result.ok && 'outOfProfile' in result.value.data).toBe(false)
  })

  it('is info within the profile', () => {
    const result = auditNegotiatedAlgorithms(cnsa1Set(), profile('cnsa1'))
    expect(result.ok && result.value.level).toBe('info')
    expect(result.ok && result.value.data['outOfProfile']).toEqual([])
  })

  it('is warn naming the categories outside the profile', () => {
    const result = auditNegotiatedAlgorithms(curve25519Set(), profile('cnsa1'))
    expect(result.ok && result.value.level).toBe('warn')
    expect(result.ok && result.value.message).toContain('cnsa1')
    expect(result.ok && result.value.data).toMatchObject({
      profile: 'cnsa1',
      outOfProfile: ['kex', 'serverHostKey', 'cipher']
    })
  })
})

describe('the handshake listener', () => {
  const connection: SSHConnection = {
    id: createConnectionId('conn-audit'),
    sessionId: createSessionId('session-audit'),
    client: {} as Client,
    status: 'connecting',
    createdAt: 0,
    lastActivity: 0,
    host: TEST_SSH.HOST,
    port: TEST_SSH.PORT,
    username: TEST_USERNAME
  }

  function register(audit: { enabled: boolean; profile?: AlgorithmAuditProfile } | undefined): {
    once: ReturnType<typeof vi.fn>
    log: ReturnType<typeof vi.fn>
  } {
    const once = vi.fn()
    const log = vi.fn()
    const connectionLogger: ConnectionLogger = {
      log,
      baseFromConfig: vi.fn(),
      baseFromConnection: () => ({
        sessionId: connection.sessionId,
        host: connection.host,
        port: connection.port
      })
    }
    registerConnectionHandlers(
      {
        pool: {} as ConnectionPool,
        store: {} as SessionStore,
        connectionLogger,
        debug: vi.fn(),
        algorithmAudit: audit
      },
      {
        client: { on: vi.fn(), once } as unknown as Client,
        connection,
        config: {} as SSHConfig,
        isSettled: () => false,
        onReady: vi.fn(),
        onError: vi.fn()
      }
    )
    return { once, log }
  }

  it.each([undefined, { enabled: false }])('is not registered when the audit is %j', (audit) => {
    expect(register(audit).once).not.toHaveBeenCalled()
  })

  it('logs ssh_algorithms_negotiated at warn under an unmet profile', () => {
    const { once, log } = register({ enabled: true, profile: profile('cnsa1') })
    expect(once).toHaveBeenCalledWith('handshake', expect.any(Function))
    const handler = once.mock.calls[0]?.[1] as (negotiated: NegotiatedAlgorithms) => void
    handler(curve25519Set())

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ host: TEST_SSH.HOST, port: TEST_SSH.PORT }),
      'warn',
      'ssh_algorithms_negotiated',
      expect.stringContaining('cnsa1'),
      expect.objectContaining({
        connectionId: connection.id,
        reason: 'algorithms_out_of_profile',
        data: expect.objectContaining({ kex: 'curve25519-sha256' }) as unknown
      })
    )
  })
})
