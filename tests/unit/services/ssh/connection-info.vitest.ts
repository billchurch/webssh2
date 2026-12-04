// tests/unit/services/ssh/connection-info.vitest.ts
// The opt-in connection-info payload (#679): its tag, and the handshake
// capture that keeps the negotiated set on the connection.

import { describe, expect, it, vi } from 'vitest'
import type { Client, NegotiatedAlgorithms } from 'ssh2'
import {
  buildConnectionInfo,
  classifyNegotiated
} from '../../../../app/services/ssh/connection-info.js'
import type { NegotiatedAlgorithmSet } from '../../../../app/services/ssh/algorithm-audit.js'
import { registerConnectionHandlers } from '../../../../app/services/ssh/connection-handlers.js'
import type { ConnectionLogger } from '../../../../app/services/ssh/connection-logger.js'
import type { ConnectionPool } from '../../../../app/services/ssh/connection-pool.js'
import type { SessionStore } from '../../../../app/state/store.js'
import type { SSHConfig, SSHConnection } from '../../../../app/services/interfaces.js'
import { createConnectionId, createSessionId } from '../../../../app/types/branded.js'
import { TEST_SSH, TEST_USERNAME } from '../../../test-constants.js'

const classicalSet: NegotiatedAlgorithmSet = {
  kex: 'curve25519-sha256',
  serverHostKey: 'ssh-ed25519',
  cipher: 'chacha20-poly1305@openssh.com',
  mac: null,
  compress: 'none'
}

const cnsa1Set: NegotiatedAlgorithmSet = {
  kex: 'ecdh-sha2-nistp384',
  serverHostKey: 'ecdsa-sha2-nistp384',
  cipher: 'aes256-gcm@openssh.com',
  mac: null,
  compress: 'none'
}

describe('classifyNegotiated', () => {
  it('tags curve25519 with ed25519 as classical', () => {
    expect(classifyNegotiated(classicalSet)).toBe('classical')
  })

  it('tags a set wholly within the cnsa1 preset as cnsa1', () => {
    expect(classifyNegotiated(cnsa1Set)).toBe('cnsa1')
    expect(
      classifyNegotiated({ ...cnsa1Set, cipher: 'aes256-ctr', mac: 'hmac-sha2-512-etm@openssh.com' })
    ).toBe('cnsa1')
  })

  it.each([
    ['kex', { kex: 'ecdh-sha2-nistp256' }],
    ['host key', { serverHostKey: 'ssh-ed25519' }],
    ['cipher', { cipher: 'aes128-gcm@openssh.com' }],
    ['mac', { cipher: 'aes256-ctr', mac: 'hmac-sha2-256' }],
    [
      'server-to-client cipher',
      { serverToClient: { cipher: 'aes128-ctr', mac: 'hmac-sha2-512', compress: 'none' } }
    ]
  ])('tags cnsa1 with one classical %s as classical', (_name, override) => {
    expect(classifyNegotiated({ ...cnsa1Set, ...override })).toBe('classical')
  })

  it.each(['mlkem768x25519-sha256', 'mlkem768nistp256-sha256', 'mlkem1024nistp384-sha384'])(
    'tags the ML-KEM key exchange %s as post-quantum',
    (kex) => {
      expect(classifyNegotiated({ ...classicalSet, kex })).toBe('post-quantum')
    }
  )

  it('does not take sntrup761 for ML-KEM', () => {
    expect(classifyNegotiated({ ...classicalSet, kex: 'sntrup761x25519-sha512' })).toBe('classical')
  })
})

describe('buildConnectionInfo', () => {
  it('sends the kex, host key and client-to-server cipher with the tag', () => {
    expect(buildConnectionInfo(cnsa1Set)).toEqual({
      kex: 'ecdh-sha2-nistp384',
      serverHostKey: 'ecdsa-sha2-nistp384',
      cipher: 'aes256-gcm@openssh.com',
      tag: 'cnsa1'
    })
  })
})

describe('the negotiated-set capture', () => {
  function register(captureNegotiated: boolean | undefined): {
    once: ReturnType<typeof vi.fn>
    connection: SSHConnection
  } {
    const connection: SSHConnection = {
      id: createConnectionId('conn-info'),
      sessionId: createSessionId('session-info'),
      client: {} as Client,
      status: 'connecting',
      createdAt: 0,
      lastActivity: 0,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      username: TEST_USERNAME
    }
    const once = vi.fn()
    registerConnectionHandlers(
      {
        pool: {} as ConnectionPool,
        store: {} as SessionStore,
        connectionLogger: {} as ConnectionLogger,
        debug: vi.fn(),
        ...(captureNegotiated === undefined ? {} : { captureNegotiated })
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
    return { once, connection }
  }

  it.each([undefined, false])('is not registered when captureNegotiated is %j', (value) => {
    expect(register(value).once).not.toHaveBeenCalled()
  })

  it('keeps the normalized handshake on the connection', () => {
    const { once, connection } = register(true)
    expect(once).toHaveBeenCalledWith('handshake', expect.any(Function))
    const handler = once.mock.calls[0]?.[1] as (negotiated: NegotiatedAlgorithms) => void
    handler({
      kex: 'curve25519-sha256',
      serverHostKey: 'ssh-ed25519',
      cs: { cipher: 'chacha20-poly1305@openssh.com', mac: '', compress: 'none', lang: '' },
      sc: { cipher: 'chacha20-poly1305@openssh.com', mac: '', compress: 'none', lang: '' }
    })
    expect(connection.negotiated).toEqual(classicalSet)
  })

  it('keeps nothing from a malformed handshake', () => {
    const { once, connection } = register(true)
    const handler = once.mock.calls[0]?.[1] as (negotiated: NegotiatedAlgorithms) => void
    handler({
      kex: '',
      serverHostKey: 'ssh-ed25519',
      cs: { cipher: 'aes256-ctr', mac: 'hmac-sha2-256', compress: 'none', lang: '' },
      sc: { cipher: 'aes256-ctr', mac: 'hmac-sha2-256', compress: 'none', lang: '' }
    })
    expect(connection.negotiated).toBeUndefined()
  })
})
