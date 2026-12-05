// tests/integration/sftp-endless-listing.vitest.ts
// An SFTP server that never ends a directory listing must not make the
// gateway hold entries without bound: the listing stops at the entry cap.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { SFTP_LIMITS } from '../../app/constants/sftp.js'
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

describe('an SFTP listing that never ends', () => {
  it('stops at the entry cap and answers the client', async () => {
    const peer = await startHostilePeer({ sftpEndlessListing: true })
    peers.push(peer)
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })
    const client = connectClient(gateway)
    let entries = -1
    client.on(SOCKET_EVENTS.SFTP_DIRECTORY, (payload: { entries?: unknown[] }) => {
      entries = payload.entries?.length ?? 0
    })
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    client.emit(SOCKET_EVENTS.SFTP_LIST, { path: '/data' })
    await vi.waitFor(() => {
      expect(entries).toBe(SFTP_LIMITS.MAX_DIRECTORY_ENTRIES)
    }, { timeout: 10_000 })
    const asked = peer.readdirs()
    await new Promise((resolve) => setTimeout(resolve, 300))

    // Before: the gateway kept asking (and holding) until the timeout
    expect(peer.readdirs()).toBe(asked)
    expect(asked).toBeLessThanOrEqual(SFTP_LIMITS.MAX_DIRECTORY_ENTRIES / 100 + 1)
  }, TEST_TIMEOUTS.network)

  it('bounds eight concurrent listings of long names on one socket', async () => {
    // Names over the file-name limit are left out; names at the limit in a
    // multi-byte script fill the byte cap before the entry cap
    const overLong = await startHostilePeer({ sftpEndlessListing: true, sftpNameLength: 300 })
    const wide = await startHostilePeer({ sftpEndlessListing: true, sftpNameChar: '\u20ac', sftpNameLength: 250 })
    peers.push(overLong, wide)
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })

    for (const peer of [overLong, wide]) {
      const client = connectClient(gateway)
      const replies: Array<{ entries: Array<{ name: string }>; truncated?: boolean; omitted?: number }> = []
      client.on(SOCKET_EVENTS.SFTP_DIRECTORY, (payload: (typeof replies)[number]) => {
        replies.push(payload)
      })
      const auth = await login(client, {
        host: TEST_IPS.LOCALHOST,
        port: peer.port,
        username: TEST_USERNAME,
        password: TEST_PASSWORD
      })
      expect(auth.success).toBe(true)
      for (let i = 0; i < 8; i++) {
        client.emit(SOCKET_EVENTS.SFTP_LIST, { path: '/data' })
      }
      await vi.waitFor(() => {
        expect(replies).toHaveLength(8)
      }, { timeout: 15_000 })

      for (const reply of replies) {
        // Before: 10,000 entries each, names kept whole, nothing flagged
        expect(reply.truncated).toBe(true)
        expect(reply.entries.every((entry) => entry.name.length <= SFTP_LIMITS.MAX_FILENAME_LENGTH)).toBe(true)
        const nameBytes = reply.entries.reduce((total, entry) => total + Buffer.byteLength(entry.name), 0)
        expect(nameBytes).toBeLessThanOrEqual(SFTP_LIMITS.MAX_DIRECTORY_BYTES)
      }
      if (peer === overLong) {
        expect(replies.every((reply) => reply.entries.length === 0 && (reply.omitted ?? 0) > 0)).toBe(true)
      } else {
        expect(replies.every((reply) => reply.entries.length < SFTP_LIMITS.MAX_DIRECTORY_ENTRIES)).toBe(true)
      }
      client.disconnect()
    }
    expect(gateway.services.budgets.execOutput.total()).toBe(0)
  }, TEST_TIMEOUTS.network * 3)

  it('bounds the whole reply for a directory at a long path', async () => {
    // Every entry repeats the directory's path; names alone under the cap
    // made a reply of tens of megabytes at a 3,600-character path
    const peer = await startHostilePeer({ sftpEndlessListing: true, sftpNameLength: 245 })
    peers.push(peer)
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })
    const client = connectClient(gateway)
    let reply: { entries: unknown[]; truncated?: boolean } | null = null
    client.on(SOCKET_EVENTS.SFTP_DIRECTORY, (payload: { entries: unknown[]; truncated?: boolean }) => {
      reply = payload
    })
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    client.emit(SOCKET_EVENTS.SFTP_LIST, { path: `/${'p'.repeat(3600)}` })
    await vi.waitFor(() => {
      expect(reply).not.toBeNull()
    }, { timeout: 15_000 })
    const received = reply as unknown as { entries: unknown[]; truncated?: boolean }
    expect(received.truncated).toBe(true)
    expect(Buffer.byteLength(JSON.stringify(received.entries))).toBeLessThanOrEqual(SFTP_LIMITS.MAX_DIRECTORY_BYTES)
    expect(gateway.services.budgets.execOutput.total()).toBe(0)
  }, TEST_TIMEOUTS.network)
})
