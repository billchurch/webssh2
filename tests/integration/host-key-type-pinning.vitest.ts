// tests/integration/host-key-type-pinning.vitest.ts
// Host key verification decides per host, not per key type: a host with a
// pinned key that presents a key of another type is refused as a mismatch,
// never offered as an unknown host. Runs a real ssh2 client (through
// SSHServiceImpl) against an in-process ssh2 server.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { AddressInfo } from 'node:net'
import Database from 'better-sqlite3'
import { Server as SSH2Server, utils as ssh2Utils } from 'ssh2'
import type { Socket as SocketIoSocket } from 'socket.io'
import { SSHServiceImpl } from '../../app/services/ssh/ssh-service.js'
import { HostKeyService } from '../../app/services/host-key/host-key-service.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { createSessionId } from '../../app/types/branded.js'
import type { HostKeyVerificationConfig } from '../../app/types/config.js'
import { createMockDependencies, createMockStore } from '../test-utils.js'
import { TEST_NETWORK, TEST_PASSWORD, TEST_USERNAME } from '../test-constants.js'
import {
  HOST_KEY_SCHEMA,
  cleanupTempDbContext,
  createTempDbContext,
  type TestContext,
} from '../unit/services/host-key/host-key-test-fixtures.js'

const READY_TIMEOUT_MS = 5000
const HOST_KEY_ALGORITHMS = ['ssh-ed25519', 'rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa']

interface KeyPair {
  privateKey: string
  /** The public key blob, base64-encoded (as stored in the host key DB) */
  publicBlob: string
}

const makeKeyPair = (type: 'ed25519' | 'rsa'): KeyPair => {
  const pair = type === 'rsa'
    ? ssh2Utils.generateKeyPairSync('rsa', { bits: 2048 })
    : ssh2Utils.generateKeyPairSync('ed25519')
  const publicBlob = pair.public.split(' ')[1]
  if (publicBlob === undefined) {
    throw new Error('generated public key has no blob')
  }
  return { privateKey: pair.private, publicBlob }
}

// Generated once: RSA generation is slow
const ED25519_A = makeKeyPair('ed25519')
const ED25519_B = makeKeyPair('ed25519')
const RSA_A = makeKeyPair('rsa')

const servers: SSH2Server[] = []

const startServer = async (hostKeys: KeyPair[]): Promise<number> => {
  const server = new SSH2Server({ hostKeys: hostKeys.map((pair) => pair.privateKey) }, (client) => {
    client.on('authentication', (ctx) => {
      ctx.accept()
    })
    client.on('error', () => {
      // The gateway side drops refused connections; nothing to do here
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  return (server.address() as AddressInfo).port
}

// A Socket.IO socket stand-in that answers host key prompts with `answer`
const createSocket = (
  answer: 'accept' | 'reject' | 'trusted'
): { socket: SocketIoSocket; emit: ReturnType<typeof vi.fn> } => {
  const events = new EventEmitter()
  const emit = vi.fn((event: string) => {
    if (event === SOCKET_EVENTS.HOSTKEY_VERIFY) {
      setImmediate(() => {
        events.emit(SOCKET_EVENTS.HOSTKEY_VERIFY_RESPONSE, { action: answer })
      })
    }
    return true
  })
  const socket = {
    emit,
    once: events.once.bind(events),
    removeListener: events.removeListener.bind(events),
  }
  return { socket: socket as unknown as SocketIoSocket, emit }
}

const emittedEvents = (emit: ReturnType<typeof vi.fn>): string[] =>
  emit.mock.calls.map((call) => String(call[0])).filter((name) => name.startsWith('hostkey:'))

describe('host key pinning across key types (real ssh2 handshake)', () => {
  let ctx: TestContext
  const services: HostKeyService[] = []

  beforeEach(() => {
    ctx = createTempDbContext('hostkey-type-')
  })

  afterEach(async () => {
    for (const service of services.splice(0)) {
      service.close()
    }
    cleanupTempDbContext(ctx)
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => {
              resolve()
            })
          })
      )
    )
  })

  const seed = (port: number, rows: Array<{ algorithm: string; key: string }>): void => {
    const db = new Database(ctx.dbPath)
    db.exec(HOST_KEY_SCHEMA)
    const insert = db.prepare('INSERT INTO host_keys (host, port, algorithm, key) VALUES (?, ?, ?, ?)')
    for (const row of rows) {
      insert.run(TEST_NETWORK.LOOPBACK_IP, port, row.algorithm, row.key)
    }
    db.close()
  }

  const connect = async (
    port: number,
    verification: Pick<HostKeyVerificationConfig, 'mode' | 'unknownKeyAction'>,
    answer: 'accept' | 'reject' | 'trusted'
  ): Promise<{ ok: boolean; events: string[]; emit: ReturnType<typeof vi.fn> }> => {
    const deps = createMockDependencies()
    deps.config.ssh.readyTimeout = READY_TIMEOUT_MS
    deps.config.ssh.algorithms.serverHostKey = [...HOST_KEY_ALGORITHMS]
    const hostKeyService = new HostKeyService({
      enabled: true,
      mode: verification.mode,
      unknownKeyAction: verification.unknownKeyAction,
      serverStore: { enabled: verification.mode !== 'client', dbPath: ctx.dbPath },
      clientStore: { enabled: verification.mode !== 'server' },
    })
    services.push(hostKeyService)
    const service = new SSHServiceImpl(deps, createMockStore(), hostKeyService)
    const { socket, emit } = createSocket(answer)

    const result = await service.connect({
      sessionId: createSessionId(`hostkey-type-${port}`),
      host: TEST_NETWORK.LOOPBACK_IP,
      port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      socket,
    })
    if (result.ok) {
      await service.disconnect(result.value.id)
    }
    return { ok: result.ok, events: emittedEvents(emit), emit }
  }

  it('refuses a pinned host that presents a key of another type as a mismatch, without a prompt', async () => {
    const port = await startServer([RSA_A])
    seed(port, [{ algorithm: 'ssh-ed25519', key: ED25519_A.publicBlob }])

    const outcome = await connect(port, { mode: 'hybrid', unknownKeyAction: 'prompt' }, 'accept')

    expect(outcome.ok).toBe(false)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_MISMATCH])
    expect(outcome.emit).toHaveBeenCalledWith(
      SOCKET_EVENTS.HOSTKEY_MISMATCH,
      expect.objectContaining({
        algorithm: 'ssh-rsa',
        storedAlgorithm: 'ssh-ed25519',
        source: 'server',
      })
    )
  })

  it('refuses a pinned host that presents another key of the pinned type', async () => {
    const port = await startServer([ED25519_B])
    seed(port, [{ algorithm: 'ssh-ed25519', key: ED25519_A.publicBlob }])

    const outcome = await connect(port, { mode: 'server', unknownKeyAction: 'prompt' }, 'accept')

    expect(outcome.ok).toBe(false)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_MISMATCH])
  })

  it('negotiates the pinned key type when the server also has others', async () => {
    // HOST_KEY_ALGORITHMS prefers ed25519; the pin is the RSA key
    const port = await startServer([ED25519_A, RSA_A])
    seed(port, [{ algorithm: 'ssh-rsa', key: RSA_A.publicBlob }])

    const outcome = await connect(port, { mode: 'server', unknownKeyAction: 'reject' }, 'reject')

    expect(outcome.ok).toBe(true)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_VERIFIED])
    expect(outcome.emit).toHaveBeenCalledWith(
      SOCKET_EVENTS.HOSTKEY_VERIFIED,
      expect.objectContaining({ algorithm: 'ssh-rsa', source: 'server' })
    )
  })

  it('connects a pinned host that presents its stored key', async () => {
    const port = await startServer([ED25519_A])
    seed(port, [{ algorithm: 'ssh-ed25519', key: ED25519_A.publicBlob }])

    const outcome = await connect(port, { mode: 'hybrid', unknownKeyAction: 'prompt' }, 'reject')

    expect(outcome.ok).toBe(true)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_VERIFIED])
  })

  it('still prompts for a host with no stored key, and connects on accept', async () => {
    const port = await startServer([ED25519_A])
    seed(port, [])

    const outcome = await connect(port, { mode: 'hybrid', unknownKeyAction: 'prompt' }, 'accept')

    expect(outcome.ok).toBe(true)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_VERIFY, SOCKET_EVENTS.HOSTKEY_VERIFIED])
  })

  it('applies unknownKeyAction reject in hybrid mode: an accepted unknown key is refused', async () => {
    const port = await startServer([ED25519_A])
    seed(port, [])

    const outcome = await connect(port, { mode: 'hybrid', unknownKeyAction: 'reject' }, 'accept')

    expect(outcome.ok).toBe(false)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_VERIFY, SOCKET_EVENTS.HOSTKEY_REJECTED])
  })

  it('in hybrid mode with reject, a key the browser store already trusts still connects', async () => {
    const port = await startServer([ED25519_A])
    seed(port, [])

    const outcome = await connect(port, { mode: 'hybrid', unknownKeyAction: 'reject' }, 'trusted')

    expect(outcome.ok).toBe(true)
    expect(outcome.events).toEqual([SOCKET_EVENTS.HOSTKEY_VERIFY, SOCKET_EVENTS.HOSTKEY_VERIFIED])
  })
})
