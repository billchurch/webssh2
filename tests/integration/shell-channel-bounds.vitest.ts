// tests/integration/shell-channel-bounds.vitest.ts
// A shell channel buffers at most about one window while its browser is not
// taking output, and a server that sends past the window is disconnected.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { SSH_CHANNEL_LIMITS } from '../../app/constants/core.js'
import { channelBufferCap } from '../../app/services/ssh/channel-flow.js'
import { RawPollingClient, closeAll, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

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

describe('a shell whose browser stops taking output', () => {
  it('lets the server send about one window, not a second one', async () => {
    const peer = await startHostilePeer({ shellFloodCounted: true })
    peers.push(peer)
    const gateway = await startGateway()
    const poller = new RawPollingClient(gateway.url)
    pollers.push(poller)
    await poller.open()
    await poller.emit(SOCKET_EVENTS.AUTH, target(peer))
    await poller.pollUntil((packet) => packet.includes('auth_result'))
    // Open the shell, then never poll again
    await poller.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })

    await vi.waitFor(() => {
      expect(peer.shellBytesSent()).toBeGreaterThanOrEqual(SSH_CHANNEL_LIMITS.WINDOW_BYTES)
    }, { timeout: 5000 })
    await new Promise((resolve) => setTimeout(resolve, 500))

    // Before: the paused channel's 2 MiB read buffer kept re-opening the
    // window, so about two windows were sent
    const held = peer.shellBytesSent() - poller.receivedBinaryBytes()
    expect(held).toBeLessThanOrEqual(channelBufferCap() + 128 * 1024)
  }, TEST_TIMEOUTS.network)

  it('disconnects a server that sends past the window', async () => {
    const peer = await startHostilePeer({ shellOverrun: true })
    peers.push(peer)
    const gateway = await startGateway()
    const poller = new RawPollingClient(gateway.url)
    pollers.push(poller)
    await poller.open()
    await poller.emit(SOCKET_EVENTS.AUTH, target(peer))
    await poller.pollUntil((packet) => packet.includes('auth_result'))
    await poller.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })

    // Before: ssh2 took everything once the window went below 0, until the
    // queued-output budget let the socket go (128 MiB later)
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(0)
    }, { timeout: 750, interval: 10 })
  }, TEST_TIMEOUTS.network)
})
