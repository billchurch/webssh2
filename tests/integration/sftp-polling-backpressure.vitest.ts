// tests/integration/sftp-polling-backpressure.vitest.ts
// An SFTP download to a long-polling client that stops polling must stop
// reading too: what waits for the client stays near the high-water mark
// instead of the whole file.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { measureQueuedOutputBytes } from '../../app/socket/socket-budget.js'
import { closeAll, onlyServerSocket, RawPollingClient, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const KIB = 1024
const MIB = 1024 * KIB
const FILE_SIZE = 16 * MIB

const peers: HostilePeer[] = []

afterEach(async () => {
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

describe('SFTP download to a long-polling client that stops polling', () => {
  it('stops reading once the client stops fetching', async () => {
    const peer = await startHostilePeer({ sftpFileSize: FILE_SIZE, sftpAnswersReads: true })
    peers.push(peer)
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })
    const poller = new RawPollingClient(gateway.url)
    await poller.open()
    await poller.emit(SOCKET_EVENTS.AUTH, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    await poller.pollUntil((packet) => packet.includes('auth_result'))

    await poller.emit(SOCKET_EVENTS.SFTP_DOWNLOAD_START, { remotePath: '/data/big.bin' })
    // From here on the client sends requests but never polls again
    await vi.waitFor(() => {
      expect(peer.reads()).toBeGreaterThan(0)
    })
    await new Promise((resolve) => {
      setTimeout(resolve, 1000)
    })

    const queued = measureQueuedOutputBytes(onlyServerSocket(gateway.io).conn) ?? 0
    expect(queued).toBeLessThan(512 * KIB)
    const chunkSize = gateway.config.ssh.sftp?.chunkSize ?? 32 * KIB
    expect(peer.reads() * chunkSize).toBeLessThan(4 * MIB)
  }, TEST_TIMEOUTS.network * 2)
})
