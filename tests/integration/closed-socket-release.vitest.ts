// tests/integration/closed-socket-release.vitest.ts
// A browser socket that goes away must take everything it held with it:
// against an SSH server that stops reading, open, park input and close,
// many times over, and nothing may stay behind in the gateway.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { STREAM_LIMITS } from '../../app/constants/core.js'
import type { Services } from '../../app/services/interfaces.js'
import {
  closeAll,
  connectClient,
  login,
  startBigWindowSshPeer,
  startGateway
} from './socket-budget-harness.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const KIB = 1024
const CYCLES = 20

afterEach(async () => {
  await closeAll()
})

/** The TCP sockets under every SSH connection the gateway opens */
function trackTransports(services: Services): unknown[] {
  const sockets: unknown[] = []
  const original = services.ssh.connect.bind(services.ssh)
  vi.spyOn(services.ssh, 'connect').mockImplementation(async (...args: Parameters<typeof original>) => {
    const result = await original(...args)
    if (result.ok) {
      sockets.push(Reflect.get(result.value.client, '_sock'))
    }
    return result
  })
  return sockets
}

const isDestroyed = (socket: unknown): boolean =>
  typeof socket === 'object' && socket !== null && Reflect.get(socket, 'destroyed') === true

describe('closing a socket whose SSH server stopped reading', () => {
  it('releases the connection, its queued input and its budget every time', async () => {
    const peer = await startBigWindowSshPeer()
    const gateway = await startGateway()
    const transports = trackTransports(gateway.services)
    const chunk = 'x'.repeat(900 * KIB)

    for (let cycle = 0; cycle < CYCLES; cycle++) {
      const client = connectClient(gateway)
      const auth = await login(client, {
        host: TEST_IPS.LOCALHOST,
        port: peer.port,
        username: TEST_USERNAME,
        password: TEST_PASSWORD
      })
      expect(auth.success).toBe(true)
      client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
      await vi.waitFor(() => {
        expect(peer.shells()).toHaveLength(cycle + 1)
      })
      await new Promise((resolve) => setTimeout(resolve, 80))
      // About 3.5 MB parked at a server that does not read
      for (let i = 0; i < 4; i++) {
        client.emit(SOCKET_EVENTS.DATA, chunk)
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      client.disconnect()
    }

    await vi.waitFor(
      () => {
        expect(transports.filter((socket) => !isDestroyed(socket))).toEqual([])
      },
      { timeout: STREAM_LIMITS.SSH_DISCONNECT_GRACE_MS + 3000 }
    )
    expect(transports).toHaveLength(CYCLES)
    expect(gateway.services.budgets.queuedInput.total()).toBe(0)
    expect(gateway.services.budgets.queuedInput.holders()).toBe(0)
    expect(gateway.io.of('/').sockets.size).toBe(0)
  }, TEST_TIMEOUTS.network * 3)
})
