// tests/integration/memory-backstop.vitest.ts
// Process memory over the high-water mark: new sockets and logins are
// refused, and the socket holding the most is shed (and only that one)
// until memory is back under the low-water mark.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { MemorySample } from '../../app/services/memory-backstop.js'
import { closeAll, connectClient, login, nextAuthResult, startGateway } from './socket-budget-harness.js'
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

type Client = ReturnType<typeof connectClient>

function watchErrors(client: Client): string[] {
  const errors: string[] = []
  client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
    errors.push(message)
  })
  return errors
}

describe('memory over the high-water mark', () => {
  it('sheds the largest holder, refuses new sockets and logins, and recovers', async () => {
    const peer = await startHostilePeer({ execBytes: 3 * MIB })
    peers.push(peer)
    // A synthetic allocation: the test sets the process's heap use
    let heapUsed = 300 * MIB
    const sample = (): MemorySample => ({ heapUsed, external: 0, rss: heapUsed, cgroupUsage: null })
    const gateway = await startGateway(undefined, {
      memory: {
        source: { sample, ceiling: () => ({ heapLimit: 1000 * MIB, processLimit: null }) },
        limits: { floorSockets: 1, minSocketBytes: 256 * 1024 }
      }
    })
    const memory = gateway.services.memory
    if (memory === undefined) {
      throw new Error('no memory backstop')
    }
    const target = { host: TEST_IPS.LOCALHOST, port: peer.port, username: TEST_USERNAME, password: TEST_PASSWORD }

    const big = connectClient(gateway)
    const bigErrors = watchErrors(big)
    expect((await login(big, target)).success).toBe(true)
    big.emit(SOCKET_EVENTS.EXEC, { command: 'hold' })
    await vi.waitFor(() => {
      expect(gateway.services.budgets.execOutput.total()).toBeGreaterThanOrEqual(3 * MIB)
    })
    const small = connectClient(gateway)
    const smallErrors = watchErrors(small)
    expect((await login(small, target)).success).toBe(true)

    heapUsed = 800 * MIB
    memory.tick()

    expect(memory.isOverloaded()).toBe(true)
    await vi.waitFor(() => {
      expect(big.connected).toBe(false)
    })
    expect(bigErrors.some((message) => message.includes('memory limit'))).toBe(true)
    expect(small.connected).toBe(true)
    expect(smallErrors).toEqual([])

    // New sockets and logins are refused while over
    const late = connectClient(gateway)
    const lateErrors = watchErrors(late)
    await vi.waitFor(() => {
      expect(lateErrors.some((message) => message.includes('Server busy'))).toBe(true)
    })
    const relogin = nextAuthResult(small)
    small.emit(SOCKET_EVENTS.AUTH, target)
    expect(await relogin).toMatchObject({ success: false })

    // Below the low-water mark everything is accepted again
    heapUsed = 500 * MIB
    memory.tick()
    expect(memory.isOverloaded()).toBe(false)
    const fresh = connectClient(gateway)
    expect((await login(fresh, target)).success).toBe(true)
  }, TEST_TIMEOUTS.network)

  it('sheds nothing when memory is high but no socket holds much', async () => {
    let heapUsed = 300 * MIB
    const gateway = await startGateway(undefined, {
      memory: {
        source: {
          sample: () => ({ heapUsed, external: 0, rss: heapUsed, cgroupUsage: null }),
          ceiling: () => ({ heapLimit: 1000 * MIB, processLimit: null })
        },
        limits: { floorSockets: 1, minSocketBytes: 256 * 1024 }
      }
    })
    const clients = [connectClient(gateway), connectClient(gateway), connectClient(gateway)]
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(3)
    })

    heapUsed = 900 * MIB
    gateway.services.memory?.tick()
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(clients.every((client) => client.connected)).toBe(true)
  }, TEST_TIMEOUTS.network)

  it('accepts a new socket once memory drops after the last socket left during pressure', async () => {
    let heapUsed = 300 * MIB
    const gateway = await startGateway(undefined, {
      memory: {
        source: {
          sample: () => ({ heapUsed, external: 0, rss: heapUsed, cgroupUsage: null }),
          ceiling: () => ({ heapLimit: 1000 * MIB, processLimit: null })
        }
      }
    })
    const first = connectClient(gateway)
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(1)
    })
    heapUsed = 800 * MIB
    gateway.services.memory?.tick()
    first.disconnect()
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(0)
    })

    // Before: with no socket left nothing sampled again, and every later
    // socket was refused for good
    heapUsed = 100 * MIB
    await new Promise((resolve) => setTimeout(resolve, 300))
    const next = connectClient(gateway)
    const errors = watchErrors(next)
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(errors).toEqual([])
    expect(next.connected).toBe(true)
  }, TEST_TIMEOUTS.network)

  it('collects garbage and accepts a new socket when memory stays high with nothing to shed', async () => {
    // What the sockets left behind is garbage that only a collection frees;
    // an idle, refusing gateway allocates nothing to prompt one
    let heapUsed = 300 * MIB
    let garbage = 0
    const collect = vi.fn(() => {
      heapUsed -= garbage
      garbage = 0
    })
    const gateway = await startGateway(undefined, {
      memory: {
        source: {
          sample: () => ({ heapUsed, external: 0, rss: heapUsed, cgroupUsage: null }),
          ceiling: () => ({ heapLimit: 1000 * MIB, processLimit: null })
        },
        collector: { kind: 'gc', collect }
      }
    })
    const first = connectClient(gateway)
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(1)
    })
    first.disconnect()
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(0)
    })
    heapUsed = 800 * MIB
    garbage = 700 * MIB
    await new Promise((resolve) => setTimeout(resolve, 300))

    // Before: refused, and memory never fell while nobody allocated
    const next = connectClient(gateway)
    const errors = watchErrors(next)
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(errors).toEqual([])
    expect(next.connected).toBe(true)
    expect(collect).toHaveBeenCalledTimes(1)
  }, TEST_TIMEOUTS.network)
})
