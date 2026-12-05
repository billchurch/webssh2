// tests/integration/output-backlog.vitest.ts
// A client that never fetches its output must not be able to make the
// gateway queue reply after reply, and a socket dropped for its backlog
// must not keep that backlog.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { STREAM_LIMITS } from '../../app/constants/core.js'
import { closeAll, RawPollingClient, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const MIB = 1024 * 1024
const peers: HostilePeer[] = []

afterEach(async () => {
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

describe('a long-polling client that sends requests and never polls', () => {
  it('is dropped once its unfetched replies pass the limit, without logging in', async () => {
    const gateway = await startGateway()
    const poller = new RawPollingClient(gateway.url)
    await poller.open()
    expect(gateway.io.of('/').sockets.size).toBe(1)

    // Every request queues an error reply (SFTP is off); none is fetched
    const batch = Array.from({ length: 3000 }, () => `42${JSON.stringify([SOCKET_EVENTS.SFTP_LIST])}`)
    for (let i = 0; i < 3; i++) {
      await poller.send(batch).catch(() => undefined)
    }

    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(0)
      expect(gateway.io.engine.clientsCount).toBe(0)
    }, { timeout: 5000 })
    expect(STREAM_LIMITS.MAX_QUEUED_OUTPUT_PACKETS).toBeLessThan(9000)
  }, TEST_TIMEOUTS.network)
})

describe('a socket evicted for the output budget', () => {
  it('lets go of its queued output at once', async () => {
    const peer = await startHostilePeer({ execBytes: 1 * MIB, execExits: true })
    peers.push(peer)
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
    for (const poller of pollers) {
      await poller.emit(SOCKET_EVENTS.EXEC, { command: 'flood' })
    }

    // Before: the socket was disconnected but its Engine.IO connection kept
    // the unfetched result until it drained or the ping timed out
    await vi.waitFor(() => {
      expect(gateway.io.engine.clientsCount).toBeLessThan(4)
    }, { timeout: 5000 })
  }, TEST_TIMEOUTS.network)
})
