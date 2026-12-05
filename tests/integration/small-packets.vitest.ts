// tests/integration/small-packets.vitest.ts
// An SSH server that sends output in tiny packets: what the gateway holds
// must cost about its bytes, not one Buffer (hundreds of bytes) per packet.
// Memory is sampled in this process (gateway, peer and client together), so
// the bounds are loose; before the change both runs grew by far more.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { SSH_CHANNEL_LIMITS } from '../../app/constants/core.js'
import { RawPollingClient, closeAll, connectClient, login, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { resolveGarbageCollector } from '../../app/services/memory-backstop.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const MIB = 1024 * 1024
const peers: HostilePeer[] = []
const pollers: RawPollingClient[] = []

afterEach(async () => {
  for (const poller of pollers.splice(0)) {
    await poller.close()
  }
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

const target = (peer: HostilePeer): { host: string; port: number; username: string; password: string } => ({
  host: TEST_IPS.LOCALHOST,
  port: peer.port,
  username: TEST_USERNAME,
  password: TEST_PASSWORD
})

const heldMemory = (): number => {
  const usage = process.memoryUsage()
  return usage.heapUsed + usage.arrayBuffers
}

/** Memory still held after a full collection */
function retainedMemory(): number {
  resolveGarbageCollector()?.collect()
  return heldMemory()
}

/** Sample memory until stopped; returns the largest growth over the start */
function sampleGrowth(): { stop: () => number } {
  const start = heldMemory()
  let peak = start
  const timer = setInterval(() => {
    peak = Math.max(peak, heldMemory())
  }, 20)
  return {
    stop: () => {
      clearInterval(timer)
      return Math.max(peak, heldMemory()) - start
    }
  }
}

describe('output in tiny packets', () => {
  it('an exec of 300,000 one-byte packets is kept at about its bytes', async () => {
    const size = 300_000
    const peer = await startHostilePeer({ execBytes: size, execPacketBytes: 1, execExits: true })
    peers.push(peer)
    const gateway = await startGateway()
    const client = connectClient(gateway)
    let received = 0
    client.on(SOCKET_EVENTS.SSH_DATA, (chunk: ArrayBuffer) => {
      received += chunk.byteLength
    })
    expect((await login(client, target(peer))).success).toBe(true)

    const growth = sampleGrowth()
    client.emit(SOCKET_EVENTS.EXEC, { command: 'tiny' })
    await vi.waitFor(() => {
      expect(received).toBeGreaterThanOrEqual(size)
    }, { timeout: TEST_TIMEOUTS.long })
    // Before: one Buffer per packet, about 350 bytes each (over 100 MB)
    expect(growth.stop()).toBeLessThan(48 * MIB)
  }, TEST_TIMEOUTS.network * 2)

  it('a paused shell sent a window of 8-byte packets holds about its bytes', async () => {
    const peer = await startHostilePeer({ shellFloodCounted: true, shellPacketBytes: 8 })
    peers.push(peer)
    const gateway = await startGateway()
    const poller = new RawPollingClient(gateway.url)
    pollers.push(poller)
    await poller.open()
    await poller.emit(SOCKET_EVENTS.AUTH, target(peer))
    await poller.pollUntil((packet) => packet.includes('auth_result'))

    const before = retainedMemory()
    // Open the shell, then never poll again
    await poller.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    await vi.waitFor(() => {
      expect(peer.shellBytesSent()).toBeGreaterThanOrEqual(SSH_CHANNEL_LIMITS.WINDOW_BYTES - 64 * 1024)
    }, { timeout: TEST_TIMEOUTS.long })
    await new Promise((resolve) => setTimeout(resolve, 300))
    // What the paused channel holds after a collection. Before: one Buffer
    // per packet, 262,144 of them (about 55 MB on the heap alone)
    expect(retainedMemory() - before).toBeLessThan(16 * MIB)
  }, TEST_TIMEOUTS.network * 2)
})
