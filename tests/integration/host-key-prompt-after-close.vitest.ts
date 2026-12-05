// tests/integration/host-key-prompt-after-close.vitest.ts
// A host-key prompt left unanswered must not call back into ssh2 once the
// SSH connection has ended: the pending prompt is dropped when the
// connection closes, so a late client answer or disconnect is harmless.
// Runs a real ssh2 client against an in-process ssh2 server.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { AddressInfo } from 'node:net'
import { Server as SSH2Server } from 'ssh2'
import type { Socket as SocketIoSocket } from 'socket.io'
import { SSHServiceImpl } from '../../app/services/ssh/ssh-service.js'
import { HostKeyService } from '../../app/services/host-key/host-key-service.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { createSessionId } from '../../app/types/branded.js'
import { createMockDependencies, createMockStore } from '../test-utils.js'
import { TEST_NETWORK, TEST_PASSWORD, TEST_USERNAME } from '../test-constants.js'
import { generateTestHostKey } from './test-host-keys.js'

const READY_TIMEOUT_MS = 300

const servers: SSH2Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve()
          })
        })
    )
  )
})

const startServer = async (): Promise<number> => {
  const hostKey = generateTestHostKey()
  const server = new SSH2Server({ hostKeys: [hostKey] }, (client) => {
    client.on('error', () => {
      // The gateway side drops the connection; nothing to do here
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  return (server.address() as AddressInfo).port
}

// A Socket.IO socket stand-in whose listeners the test can fire
const createPromptSocket = (): { socket: SocketIoSocket; events: EventEmitter; emit: ReturnType<typeof vi.fn> } => {
  const events = new EventEmitter()
  const emit = vi.fn()
  const socket = {
    emit,
    once: events.once.bind(events),
    removeListener: events.removeListener.bind(events)
  }
  return { socket: socket as unknown as SocketIoSocket, events, emit }
}

describe('host-key prompt outliving the SSH connection', () => {
  it('drops the prompt when the connection times out, so a late answer or disconnect is harmless', async () => {
    const port = await startServer()
    const deps = createMockDependencies()
    deps.config.ssh.readyTimeout = READY_TIMEOUT_MS
    const hostKeyService = new HostKeyService({
      enabled: true,
      mode: 'client',
      unknownKeyAction: 'prompt',
      serverStore: { enabled: false, dbPath: '/nonexistent.db' },
      clientStore: { enabled: true }
    })
    const service = new SSHServiceImpl(deps, createMockStore(), hostKeyService)
    const { socket, events, emit } = createPromptSocket()

    const result = await service.connect({
      sessionId: createSessionId('hostkey-prompt-session'),
      host: TEST_NETWORK.LOOPBACK_IP,
      port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      socket
    })

    expect(emit).toHaveBeenCalledWith(SOCKET_EVENTS.HOSTKEY_VERIFY, expect.anything())
    expect(result.ok).toBe(false)

    // Once the connection has closed, the prompt's listeners (and its timer)
    // are gone
    await vi.waitFor(() => {
      expect(events.listenerCount('disconnect')).toBe(0)
      expect(events.listenerCount(SOCKET_EVENTS.HOSTKEY_VERIFY_RESPONSE)).toBe(0)
    })

    // A late answer or disconnect reaches nothing that calls into ssh2
    expect(() => events.emit(SOCKET_EVENTS.HOSTKEY_VERIFY_RESPONSE, { action: 'reject' })).not.toThrow()
    expect(() => events.emit('disconnect')).not.toThrow()
  })
})
