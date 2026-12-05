// tests/integration/log-rate-limit-per-client.vitest.ts
// logging.controls.rateLimit holds per client address across sockets:
// reconnecting does not give a client a new allowance.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeAll, connectClient, startGateway } from './socket-budget-harness.js'
import { TEST_IPS, TEST_NETWORK } from '../test-constants.js'

const LIMIT = 2
const RECONNECTS = 6

afterEach(async () => {
  vi.restoreAllMocks()
  await closeAll()
})

const sessionInits = (chunks: readonly string[], clientIp: string): number =>
  chunks
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record['event'] === 'session_init' && record['client_ip'] === clientIp)
    .length

describe('log rate limit across reconnects', () => {
  it('keeps one allowance per client address, whatever the number of sockets', async () => {
    const stdout: string[] = []
    const realWrite = process.stdout.write.bind(process.stdout)
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      const text = String(chunk)
      if (text.startsWith('{')) {
        stdout.push(text)
        return true
      }
      return realWrite(text)
    })
    const gateway = await startGateway((config) => {
      config.http.trustProxy = [TEST_NETWORK.LOOPBACK_IP]
      config.logging = {
        ...config.logging,
        controls: { rateLimit: { rules: [{ target: 'session_init', limit: LIMIT, intervalMs: 60_000 }] } }
      }
    })

    // Distinct addresses from other tests: the store is process-wide
    const repeat = TEST_IPS.PRIVATE_10_1_0_1
    const other = TEST_IPS.PRIVATE_11_0_0_1
    for (let i = 0; i < RECONNECTS; i++) {
      const client = connectClient(gateway, 'ssh', repeat)
      await new Promise<void>((resolve) => { client.on('connect', () => { resolve() }) })
      client.disconnect()
    }
    const fresh = connectClient(gateway, 'ssh', other)
    await new Promise<void>((resolve) => { fresh.on('connect', () => { resolve() }) })

    await vi.waitFor(() => {
      expect(sessionInits(stdout, other)).toBe(1)
    })
    expect(sessionInits(stdout, repeat)).toBe(LIMIT)
  })
})
