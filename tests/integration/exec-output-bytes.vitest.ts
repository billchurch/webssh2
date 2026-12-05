// tests/integration/exec-output-bytes.vitest.ts
// Exec output that is not valid UTF-8 must reach the client as the bytes
// the server sent, not decoded into replacement characters (which doubled
// what the gateway held and was not what the budget counted).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { closeAll, connectClient, login, startGateway } from './socket-budget-harness.js'
import { startHostilePeer, type HostilePeer } from './hostile-peers.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const KIB = 1024
const peers: HostilePeer[] = []

afterEach(async () => {
  await closeAll()
  for (const peer of peers.splice(0)) {
    await peer.close()
  }
})

describe('exec output that is not text', () => {
  it('arrives as the bytes the server printed, counted at their size', async () => {
    const size = 256 * KIB
    const peer = await startHostilePeer({ execBytes: size, execExits: true, execFill: 0xFF })
    peers.push(peer)
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const chunks: Buffer[] = []
    client.on(SOCKET_EVENTS.SSH_DATA, (chunk: string | ArrayBuffer) => {
      chunks.push(Buffer.from(chunk as ArrayBuffer))
    })
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    client.emit(SOCKET_EVENTS.EXEC, { command: 'ffflood' })
    await vi.waitFor(() => {
      expect(chunks.reduce((total, chunk) => total + chunk.length, 0)).toBeGreaterThanOrEqual(size)
    }, { timeout: TEST_TIMEOUTS.long })

    const received = Buffer.concat(chunks)
    // Before: each 0xFF became U+FFFD (three bytes on the wire, two on the heap)
    expect(received).toHaveLength(size)
    expect(received.every((byte) => byte === 0xFF)).toBe(true)
  }, TEST_TIMEOUTS.network)
})
