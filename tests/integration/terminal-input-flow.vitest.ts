// tests/integration/terminal-input-flow.vitest.ts
// Terminal input towards peers that stop reading, against a real gateway:
// a flood of one-byte `data` events must not queue one write each, and an
// SSH server that opens a huge window and stops reading its TCP socket must
// still hit the input cap.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Duplex } from 'node:stream'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Services } from '../../app/services/interfaces.js'
import {
  closeAll,
  connectClient,
  login,
  onlyServerSocket,
  startBigWindowSshPeer,
  startGateway,
  startTelnetPeer,
  type Gateway
} from './socket-budget-harness.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const KIB = 1024
const TINY_EVENTS = 20_000

afterEach(async () => {
  await closeAll()
})

interface ShellWrites {
  /** write() calls on the shell stream */
  calls(): number
  /** The shell stream's queue, once it is open */
  queued(): number
}

/** Count writes into each shell stream the gateway opens */
function trackShellWrites(services: Services, protocol: 'ssh' | 'telnet'): ShellWrites {
  let calls = 0
  let current: Duplex | null = null
  const target = protocol === 'ssh' ? services.ssh : services.telnet
  if (target === undefined) {
    throw new Error('telnet service not enabled')
  }
  const original = target.shell.bind(target)
  vi.spyOn(target, 'shell').mockImplementation(async (...args: Parameters<typeof original>) => {
    const result = await original(...args)
    if (result.ok) {
      const stream: Duplex = result.value
      current = stream
      const write = stream.write.bind(stream) as (chunk: unknown) => boolean
      stream.write = ((chunk: unknown) => {
        calls += 1
        return write(chunk)
      }) as Duplex['write']
    }
    return result
  })
  return { calls: () => calls, queued: () => current?.writableLength ?? 0 }
}

/** The TCP socket under the gateway's SSH connection */
function trackSshTransport(services: Services): { queued(): number } {
  let socket: unknown = null
  const original = services.ssh.connect.bind(services.ssh)
  vi.spyOn(services.ssh, 'connect').mockImplementation(async (...args: Parameters<typeof original>) => {
    const result = await original(...args)
    if (result.ok) {
      socket = Reflect.get(result.value.client, '_sock')
    }
    return result
  })
  return {
    queued: () => {
      if (typeof socket !== 'object' || socket === null) {
        return 0
      }
      const length: unknown = Reflect.get(socket, 'writableLength')
      return typeof length === 'number' ? length : 0
    }
  }
}

/** Resolve with whether the client was disconnected within `ms` */
function disconnectedWithin(client: ReturnType<typeof connectClient>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (client.disconnected) {
      resolve(true)
      return
    }
    const timer = setTimeout(() => {
      resolve(false)
    }, ms)
    client.once('disconnect', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

/** Count `data` events the gateway's socket has received */
function countServerData(gateway: Gateway, namespace: 'ssh' | 'telnet'): () => number {
  let count = 0
  const io = namespace === 'telnet' ? gateway.telnetIo : gateway.io
  if (io === null) {
    throw new Error('namespace not enabled')
  }
  onlyServerSocket(io).on(SOCKET_EVENTS.DATA, () => {
    count += 1
  })
  return () => count
}

async function openShell(
  gateway: Gateway,
  port: number,
  protocol: 'ssh' | 'telnet'
): Promise<ReturnType<typeof connectClient>> {
  const client = connectClient(gateway, protocol)
  const auth = await login(client, {
    host: TEST_IPS.LOCALHOST,
    port,
    username: TEST_USERNAME,
    password: TEST_PASSWORD
  })
  expect(auth.success).toBe(true)
  client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
  return client
}

/**
 * Fill the kernel's socket buffers with large chunks until the gateway
 * itself queues input, then send one-byte events. Each must not become a
 * queued write of its own.
 */
async function floodWithTinyEvents(
  client: ReturnType<typeof connectClient>,
  gatewayQueued: () => number,
  received: () => number
): Promise<number> {
  const big = 'x'.repeat(256 * KIB)
  let sent = 0
  for (let i = 0; i < 12 && gatewayQueued() === 0; i++) {
    client.emit(SOCKET_EVENTS.DATA, big)
    sent += 1
    await vi.waitFor(() => {
      expect(received()).toBe(sent)
    })
  }
  expect(gatewayQueued()).toBeGreaterThan(0)
  for (let i = 0; i < TINY_EVENTS; i++) {
    client.emit(SOCKET_EVENTS.DATA, 'y')
  }
  sent += TINY_EVENTS
  await vi.waitFor(
    () => {
      expect(received()).toBe(sent)
    },
    { timeout: TEST_TIMEOUTS.network }
  )
  return sent
}

describe('one-byte data events towards a peer that stops reading', () => {
  it('telnet: merges them instead of queueing one write each', async () => {
    const peer = await startTelnetPeer((socket) => {
      socket.pause()
    })
    const gateway = await startGateway((config) => {
      if (config.telnet !== undefined) {
        config.telnet.enabled = true
        config.telnet.auth.loginPrompt = ''
      }
    })
    const writes = trackShellWrites(gateway.services, 'telnet')
    const client = await openShell(gateway, peer.port, 'telnet')
    await vi.waitFor(() => {
      expect(peer.sockets).toHaveLength(1)
    })
    await vi.waitFor(() => {
      expect(gateway.telnetIo).not.toBeNull()
    })
    const received = countServerData(gateway, 'telnet')
    const sent = await floodWithTinyEvents(client, writes.queued, received)

    expect(sent).toBeGreaterThan(TINY_EVENTS)
    // Before merging, every one-byte event was a queued write of its own
    expect(writes.calls()).toBeLessThan(200)
    expect(client.connected).toBe(true)
  }, TEST_TIMEOUTS.network * 2)

  it('SSH: merges them while the TCP socket has a backlog', async () => {
    const peer = await startBigWindowSshPeer()
    const gateway = await startGateway()
    const writes = trackShellWrites(gateway.services, 'ssh')
    const transport = trackSshTransport(gateway.services)
    const client = await openShell(gateway, peer.port, 'ssh')
    await vi.waitFor(() => {
      expect(peer.shells()).toHaveLength(1)
    })
    await new Promise((resolve) => {
      setTimeout(resolve, 200)
    })
    const received = countServerData(gateway, 'ssh')
    // The channel never queues here (its window is huge); the backlog is
    // on the gateway's TCP socket to the peer
    const queued = (): number => transport.queued()
    await floodWithTinyEvents(client, queued, received)

    expect(writes.calls()).toBeLessThan(200)
  }, TEST_TIMEOUTS.network * 2)
})

describe('an SSH server that opens a huge window and stops reading', () => {
  it('still hits the input cap: the TCP socket queue counts', async () => {
    const peer = await startBigWindowSshPeer()
    const gateway = await startGateway()
    const client = await openShell(gateway, peer.port, 'ssh')
    const errors: string[] = []
    client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
      errors.push(message)
    })
    await vi.waitFor(() => {
      expect(peer.shells()).toHaveLength(1)
    })
    // Let the peer stop reading before the flood
    await new Promise((resolve) => {
      setTimeout(resolve, 200)
    })

    // 48 MiB; the 4 MiB cap must trip long before it is all sent
    const chunk = 'x'.repeat(512 * KIB)
    for (let i = 0; i < 96 && client.connected; i++) {
      client.emit(SOCKET_EVENTS.DATA, chunk)
    }

    expect(await disconnectedWithin(client, 30_000)).toBe(true)
    expect(errors.some((message) => message.includes('input limit'))).toBe(true)
  }, 45_000)
})

describe('an SSH server that opens a huge window, starts a key exchange and stops reading', () => {
  it('still hits the input cap: packets held for the key exchange count', async () => {
    const peer = await startBigWindowSshPeer({ rekey: true })
    const gateway = await startGateway()
    const client = await openShell(gateway, peer.port, 'ssh')
    const errors: string[] = []
    client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
      errors.push(message)
    })
    await vi.waitFor(() => {
      expect(peer.shells()).toHaveLength(1)
    })
    await new Promise((resolve) => {
      setTimeout(resolve, 200)
    })

    const chunk = 'x'.repeat(512 * KIB)
    for (let i = 0; i < 96 && client.connected; i++) {
      client.emit(SOCKET_EVENTS.DATA, chunk)
    }

    expect(await disconnectedWithin(client, 30_000)).toBe(true)
    expect(errors.some((message) => message.includes('input limit'))).toBe(true)
  }, 45_000)
})
