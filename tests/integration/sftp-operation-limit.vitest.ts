// tests/integration/sftp-operation-limit.vitest.ts
// One socket must not run unbounded SFTP requests at once: 150 listings on
// the shell backend against a server whose commands never finish would
// otherwise hold 150 command outputs in the gateway.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { closeAll, connectClient, login, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const peers: HostilePeer[] = []

afterEach(async () => {
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

describe('concurrent SFTP requests on one socket', () => {
  it('runs at most sftp.maxConcurrentOperations and refuses the rest', async () => {
    const peer = await startHostilePeer({ execBytes: 1024 })
    peers.push(peer)
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
        config.ssh.sftp.backend = 'shell'
        config.ssh.sftp.maxConcurrentOperations = 8
      }
    })
    const client = connectClient(gateway)
    const refusals: string[] = []
    client.on(SOCKET_EVENTS.SFTP_ERROR, (payload: { code?: string }) => {
      refusals.push(payload.code ?? '')
    })
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    for (let i = 0; i < 150; i++) {
      client.emit(SOCKET_EVENTS.SFTP_LIST, { path: '/data' })
    }

    // The default; set explicitly so the test reads the same before the limit existed
    const limit = 8
    await vi.waitFor(() => {
      expect(refusals.filter((code) => code === 'SFTP_RATE_LIMITED')).toHaveLength(150 - limit)
    })
    await new Promise((resolve) => {
      setTimeout(resolve, 200)
    })
    expect(peer.execs()).toBeLessThanOrEqual(limit)
  }, TEST_TIMEOUTS.network)
})
