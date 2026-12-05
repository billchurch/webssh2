// tests/integration/session-capacity.vitest.ts
// Logged-in sessions are bounded: a login that succeeded takes a session
// slot, held until the socket closes; one client address holds at most its
// share; a login that fails or never completes holds none.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as NetServer, type Socket as NetSocket } from 'node:net'
import { SESSION_CLIENT_LIMIT_MESSAGE, SESSION_LIMIT_MESSAGE } from '../../app/socket/adapters/session-slot.js'
import { closeAll, connectClient, login, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_NETWORK, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const peers: HostilePeer[] = []

afterEach(async () => {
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

describe('session slots', () => {
  it('refuses a login while every slot is taken, and frees a slot when a socket closes', async () => {
    const peer = await startHostilePeer({})
    peers.push(peer)
    const gateway = await startGateway((config) => {
      config.ssh.maxSessions = 2
    })
    const first = connectClient(gateway)
    const second = connectClient(gateway)
    expect((await login(first, target(peer))).success).toBe(true)
    expect((await login(second, target(peer))).success).toBe(true)

    // Before: every login was taken on
    const third = connectClient(gateway)
    const refused = await login(third, target(peer))
    expect(refused).toMatchObject({ success: false, message: SESSION_LIMIT_MESSAGE })

    // A failed login holds no slot; a closed socket gives its slot back
    expect((await login(third, { ...target(peer), password: `${TEST_PASSWORD}x` })).success).toBe(false)
    first.disconnect()
    await vi.waitFor(() => {
      expect(gateway.services.sessionSlots?.inUse()).toBe(1)
    })
    expect((await login(third, target(peer))).success).toBe(true)
    expect(gateway.services.sessionSlots?.inUse()).toBe(2)
  }, TEST_TIMEOUTS.network)

  it('keeps the slot across a re-login on the same socket', async () => {
    const peer = await startHostilePeer({})
    peers.push(peer)
    const gateway = await startGateway((config) => {
      config.ssh.maxSessions = 1
    })
    const client = connectClient(gateway)
    expect((await login(client, target(peer))).success).toBe(true)
    expect((await login(client, target(peer))).success).toBe(true)
    expect(gateway.services.sessionSlots?.inUse()).toBe(1)
  }, TEST_TIMEOUTS.network)

  it('caps the sessions of one client address, and not of a peer that looks like a proxy', async () => {
    const peer = await startHostilePeer({})
    peers.push(peer)
    const trusting = await startGateway((config) => {
      config.ssh.maxSessionsPerClient = 2
      config.http.trustProxy = [TEST_NETWORK.LOOPBACK_IP]
    })
    const visitor = `${TEST_NETWORK.FORWARDED_IP_PREFIX}1`
    for (let i = 0; i < 2; i++) {
      expect((await login(connectClient(trusting, 'ssh', visitor), target(peer))).success).toBe(true)
    }
    // Before: one address could take every slot
    const third = await login(connectClient(trusting, 'ssh', visitor), target(peer))
    expect(third).toMatchObject({ success: false, message: SESSION_CLIENT_LIMIT_MESSAGE })
    const other = await login(connectClient(trusting, 'ssh', `${TEST_NETWORK.FORWARDED_IP_PREFIX}2`), target(peer))
    expect(other.success).toBe(true)

    // Loopback peer, http.trustProxy unset: the per-address cap is skipped
    const untrusting = await startGateway((config) => {
      config.ssh.maxSessionsPerClient = 1
    })
    for (let i = 0; i < 3; i++) {
      expect((await login(connectClient(untrusting), target(peer))).success).toBe(true)
    }
  }, TEST_TIMEOUTS.network)

  it('holds no slot for a login that has not completed', async () => {
    const peer = await startHostilePeer({})
    peers.push(peer)
    // A server that accepts TCP and never speaks: the login hangs
    const sockets: NetSocket[] = []
    const silent: NetServer = createServer((socket) => {
      sockets.push(socket)
      socket.on('error', () => undefined)
    })
    const silentPort = await new Promise<number>((resolve) => {
      silent.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
        const address = silent.address()
        resolve(typeof address === 'object' && address !== null ? address.port : 0)
      })
    })
    try {
      const gateway = await startGateway((config) => {
        config.ssh.maxSessions = 1
      })
      const hanging = connectClient(gateway)
      hanging.emit('authenticate', { ...target(peer), port: silentPort })
      await vi.waitFor(() => {
        expect(sockets).toHaveLength(1)
      })
      // Before: the slot was taken when the login started
      expect(gateway.services.sessionSlots?.inUse()).toBe(0)
      expect((await login(connectClient(gateway), target(peer))).success).toBe(true)
    } finally {
      for (const socket of sockets) {
        socket.destroy()
      }
      silent.close()
    }
  }, TEST_TIMEOUTS.network)
})
