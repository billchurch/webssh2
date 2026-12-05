// tests/integration/process-budgets.vitest.ts
// Per-socket limits multiplied by many sockets must still fit the gateway:
// queued terminal input, exec output, output queued for clients that stop
// polling, and SFTP read-ahead against a server that never answers reads
// are each bounded by a process-wide budget.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import {
  closeAll,
  connectClient,
  login,
  RawPollingClient,
  startGateway,
  startTelnetPeer,
  type Gateway
} from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_NETWORK, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const KIB = 1024
const MIB = 1024 * KIB

const peers: HostilePeer[] = []

afterEach(async () => {
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

async function hostilePeer(options: Parameters<typeof startHostilePeer>[0]): Promise<HostilePeer> {
  const peer = await startHostilePeer(options)
  peers.push(peer)
  return peer
}

type Client = ReturnType<typeof connectClient>

interface Watched {
  readonly client: Client
  readonly errors: string[]
}

async function loggedIn(
  gateway: Gateway,
  port: number,
  protocol: 'ssh' | 'telnet' = 'ssh',
  forwardedFor?: string
): Promise<Watched> {
  const client = connectClient(gateway, protocol, forwardedFor)
  const errors: string[] = []
  client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
    errors.push(message)
  })
  client.on(SOCKET_EVENTS.SFTP_ERROR, (payload: { message?: string }) => {
    errors.push(payload.message ?? '')
  })
  const auth = await login(client, {
    host: TEST_IPS.LOCALHOST,
    port,
    username: TEST_USERNAME,
    password: TEST_PASSWORD
  })
  expect(auth.success).toBe(true)
  return { client, errors }
}

describe('terminal input across many sockets', () => {
  it('disconnects the largest holders once the total input budget is full', async () => {
    const peer = await startTelnetPeer((socket) => {
      socket.pause()
    })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalQueuedInputBytes = 3 * MIB
      if (config.telnet !== undefined) {
        config.telnet.enabled = true
        config.telnet.auth.loginPrompt = ''
      }
    })
    const sockets: Watched[] = []
    for (let i = 0; i < 6; i++) {
      const watched = await loggedIn(gateway, peer.port, 'telnet')
      watched.client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
      sockets.push(watched)
    }
    await vi.waitFor(() => {
      expect(peer.sockets).toHaveLength(6)
    })

    // 3 MiB per socket: under the 4 MiB per-socket cap, 18 MiB in all
    const chunk = 'x'.repeat(512 * KIB)
    for (let round = 0; round < 6; round++) {
      for (const { client } of sockets) {
        if (client.connected) {
          client.emit(SOCKET_EVENTS.DATA, chunk)
        }
      }
      await pause(50)
    }
    await pause(500)

    const cut = sockets.filter(({ errors }) => errors.some((message) => message.includes('input limit')))
    expect(cut.length).toBeGreaterThan(0)
    // A chunk the telnet stream has handed to its TCP socket is counted on
    // both until the socket takes it: allow one chunk over
    expect(gateway.services.budgets.queuedInput.total()).toBeLessThanOrEqual(3 * MIB + 512 * KIB)

    // Someone typing still gets through
    const typist = await loggedIn(gateway, peer.port, 'telnet')
    typist.client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    await pause(100)
    typist.client.emit(SOCKET_EVENTS.DATA, 'ls\r')
    await pause(200)
    expect(typist.client.connected).toBe(true)
    expect(typist.errors).toEqual([])
  }, TEST_TIMEOUTS.network * 2)
})

describe('exec output across many sockets', () => {
  it('stops execs once the total exec output budget is full', async () => {
    const peer = await hostilePeer({ execBytes: 3 * MIB })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalExecOutputBytes = 8 * MIB
    })
    const sockets: Watched[] = []
    for (let i = 0; i < 3; i++) {
      sockets.push(await loggedIn(gateway, peer.port))
    }
    // 2 execs per socket, each holding 3 MiB and never finishing: 18 MiB
    for (const { client } of sockets) {
      client.emit(SOCKET_EVENTS.EXEC, { command: 'flood' })
      client.emit(SOCKET_EVENTS.EXEC, { command: 'flood' })
    }
    await vi.waitFor(() => {
      expect(peer.execs()).toBe(6)
    })

    await vi.waitFor(
      () => {
        const busy = sockets.flatMap(({ errors }) => errors).filter((message) => message.includes('Server busy'))
        expect(busy.length).toBeGreaterThan(0)
      },
      { timeout: 15_000 }
    )
    expect(gateway.services.budgets.execOutput.total()).toBeLessThanOrEqual(8 * MIB)
  }, TEST_TIMEOUTS.network * 2)
})

describe('output queued for clients that stop polling', () => {
  it('disconnects the sockets holding the most once the total output budget is full', async () => {
    const peer = await hostilePeer({ execBytes: 1 * MIB, execExits: true })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalQueuedOutputBytes = 2 * MIB
    })
    const pollers: RawPollingClient[] = []
    for (let i = 0; i < 4; i++) {
      const poller = new RawPollingClient(gateway.url)
      await poller.open()
      await poller.emit(SOCKET_EVENTS.AUTH, {
        host: TEST_IPS.LOCALHOST,
        port: peer.port,
        username: TEST_USERNAME,
        password: TEST_PASSWORD
      })
      await poller.pollUntil((packet) => packet.includes('auth_result'))
      pollers.push(poller)
    }
    // Each asks for 1 MiB of exec output and never fetches it
    for (const poller of pollers) {
      await poller.emit(SOCKET_EVENTS.EXEC, { command: 'flood' })
    }
    await vi.waitFor(() => {
      expect(peer.execs()).toBe(4)
    })

    await vi.waitFor(
      () => {
        expect(gateway.io.of('/').sockets.size).toBeLessThan(4)
      },
      { timeout: 15_000 }
    )
    expect(gateway.services.budgets.queuedOutput.total()).toBeLessThanOrEqual(2 * MIB)
  }, TEST_TIMEOUTS.network * 2)
})

describe('SFTP read-ahead against a server that never answers reads', () => {
  it('keeps read buffers across sockets within the budget', async () => {
    const peer = await hostilePeer({ sftpFileSize: 100 * MIB })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalExecOutputBytes = 2 * MIB
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })
    const sockets: Watched[] = []
    for (let i = 0; i < 3; i++) {
      sockets.push(await loggedIn(gateway, peer.port))
    }
    // 2 downloads per socket; each may read 1 MiB ahead on its own
    for (const { client } of sockets) {
      client.emit(SOCKET_EVENTS.SFTP_DOWNLOAD_START, { remotePath: '/data/big.bin' })
      client.emit(SOCKET_EVENTS.SFTP_DOWNLOAD_START, { remotePath: '/data/big.bin' })
    }
    await vi.waitFor(
      () => {
        expect(peer.reads()).toBeGreaterThan(0)
      },
      { timeout: 15_000 }
    )
    await pause(500)

    const chunkSize = gateway.config.ssh.sftp?.chunkSize ?? 32 * KIB
    expect(peer.reads()).toBeLessThanOrEqual((2 * MIB) / chunkSize)
    expect(gateway.services.budgets.execOutput.total()).toBeLessThanOrEqual(2 * MIB)
  }, TEST_TIMEOUTS.network * 2)
})

describe('shell-backend commands that print a lot and never finish', () => {
  it('count their output against the exec output budget', async () => {
    const peer = await hostilePeer({ execBytes: 3 * MIB })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalExecOutputBytes = 8 * MIB
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
        config.ssh.sftp.backend = 'shell'
      }
    })
    const { client, errors } = await loggedIn(gateway, peer.port)
    // Six listings of 3 MiB each, under the 8 MiB per-command cap: 18 MiB
    for (let i = 0; i < 6; i++) {
      client.emit(SOCKET_EVENTS.SFTP_LIST, { path: '/data' })
    }
    await vi.waitFor(() => {
      expect(peer.execs()).toBe(6)
    })

    await vi.waitFor(
      () => {
        expect(errors.filter((message) => message.includes('Server busy')).length).toBeGreaterThan(0)
      },
      { timeout: 15_000 }
    )
    expect(gateway.services.budgets.execOutput.total()).toBeLessThanOrEqual(8 * MIB)
  }, TEST_TIMEOUTS.network * 2)
})

describe('SFTP uploads to a server that never acknowledges writes', () => {
  it('count pending chunks against the input budget', async () => {
    const peer = await hostilePeer({ sftpWithholdsWrites: true })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalQueuedInputBytes = 128 * KIB
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })
    const { client, errors } = await loggedIn(gateway, peer.port)
    const ready = new Promise<{ transferId: string }>((resolve) => {
      client.once(SOCKET_EVENTS.SFTP_UPLOAD_READY, resolve)
    })
    client.emit(SOCKET_EVENTS.SFTP_UPLOAD_START, {
      transferId: 'up-1',
      remotePath: '/data/upload.bin',
      fileName: 'upload.bin',
      fileSize: 8 * MIB,
      overwrite: true
    })
    const { transferId } = await ready

    // Chunks sent without waiting for acknowledgements, 32 KiB each: 256 KiB
    const data = Buffer.alloc(32 * KIB, 0x55).toString('base64')
    for (let index = 0; index < 8; index++) {
      client.emit(SOCKET_EVENTS.SFTP_UPLOAD_CHUNK, { transferId, chunkIndex: index, data, isLast: false })
    }

    await vi.waitFor(
      () => {
        expect(errors.filter((message) => message.includes('upload limit')).length).toBeGreaterThan(0)
      },
      { timeout: 15_000 }
    )
    expect(gateway.services.budgets.queuedInput.total()).toBeLessThanOrEqual(128 * KIB)
  }, TEST_TIMEOUTS.network * 2)
})

describe('one client holding the exec budget with many small execs', () => {
  it('cannot starve another client: the larger owner is stopped first', async () => {
    const hog = await hostilePeer({ execBytes: 1 * MIB })
    const honest = await hostilePeer({ execBytes: 5 * MIB, execExits: true })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalExecOutputBytes = 16 * MIB
      config.http.trustProxy = [TEST_NETWORK.LOOPBACK_IP]
    })
    // 4 sockets x 4 execs x 1 MiB from one address, never finishing
    for (let i = 0; i < 4; i++) {
      const { client } = await loggedIn(gateway, hog.port, 'ssh', TEST_IPS.PRIVATE_192)
      for (let e = 0; e < 4; e++) {
        client.emit(SOCKET_EVENTS.EXEC, { command: 'hold' })
      }
    }
    await vi.waitFor(() => {
      expect(hog.execs()).toBe(16)
    })
    await vi.waitFor(() => {
      expect(gateway.services.budgets.execOutput.total()).toBeGreaterThanOrEqual(15 * MIB)
    })

    // Another client's 5 MiB result must get through
    const user = await loggedIn(gateway, honest.port, 'ssh', TEST_IPS.PRIVATE_10)
    let received = 0
    user.client.on(SOCKET_EVENTS.SSH_DATA, (chunk: ArrayBuffer) => {
      received += chunk.byteLength
    })
    user.client.emit(SOCKET_EVENTS.EXEC, { command: 'report' })
    await vi.waitFor(
      () => {
        expect(user.errors.filter((message) => message.includes('Server busy'))).toEqual([])
        expect(received).toBe(5 * MIB)
      },
      { timeout: 15_000 }
    )
  }, TEST_TIMEOUTS.network * 2)
})

describe('many shells whose clients stop fetching', () => {
  it("count each paused stream's buffer, and the largest are let go", async () => {
    const peer = await hostilePeer({ shellFlood: true })
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalQueuedOutputBytes = 4 * MIB
    })
    for (let i = 0; i < 4; i++) {
      const poller = new RawPollingClient(gateway.url)
      await poller.open()
      await poller.emit(SOCKET_EVENTS.AUTH, {
        host: TEST_IPS.LOCALHOST,
        port: peer.port,
        username: TEST_USERNAME,
        password: TEST_PASSWORD
      })
      await poller.pollUntil((packet) => packet.includes('auth_result'))
      // Open the shell, then never poll again
      await poller.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    }

    // Each paused shell keeps about one channel window (2 MiB) buffered,
    // which the output queue measure did not see
    await vi.waitFor(
      () => {
        expect(gateway.io.of('/').sockets.size).toBeLessThan(4)
      },
      { timeout: 15_000 }
    )
  }, TEST_TIMEOUTS.network * 2)
})
