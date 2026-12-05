// tests/integration/sftp-start-path.vitest.ts
// With ssh.sftp.allowedPaths that leave out the home directory, the panel's
// first listing (~) opens at the first allowed path instead of failing.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { closeAll, connectClient, login, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const ALLOWED = '/data'
const peers: HostilePeer[] = []

afterEach(async () => {
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

describe('SFTP panel start under allowedPaths', () => {
  it('lists the first allowed path when ~ is not allowed', async () => {
    // The peer's home directory (REALPATH .) is /, outside /data
    const peer = await startHostilePeer({})
    peers.push(peer)
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
        config.ssh.sftp.allowedPaths = [ALLOWED]
      }
    })
    const client = connectClient(gateway)
    const listed: string[] = []
    const errors: unknown[] = []
    client.on(SOCKET_EVENTS.SFTP_DIRECTORY, (payload: { path?: string }) => {
      listed.push(payload.path ?? '')
    })
    client.on(SOCKET_EVENTS.SFTP_ERROR, (payload: unknown) => {
      errors.push(payload)
    })
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    client.emit(SOCKET_EVENTS.SFTP_LIST, { path: '~' })
    await vi.waitFor(() => {
      expect(listed.length + errors.length).toBeGreaterThan(0)
    }, { timeout: 10_000 })
    expect(errors).toEqual([])
    expect(listed).toEqual([ALLOWED])
  }, TEST_TIMEOUTS.network)
})
