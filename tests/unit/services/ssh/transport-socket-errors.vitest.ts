// tests/unit/services/ssh/transport-socket-errors.vitest.ts
// For a name resolved already, the SSH service opens the TCP socket before
// handing it to ssh2. If ssh2 then refuses the config (an unparsable key),
// that socket must be closed, and a refused connection on it must not be an
// uncaught error that stops the process.

import { describe, expect, it, vi } from 'vitest'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import { SSHServiceImpl } from '../../../../app/services/ssh/ssh-service.js'
import {
  connectResolvedSocket,
  type ResolvedSocketTarget
} from '../../../../app/ssh/bounded-resolver.js'
import { createSessionId } from '../../../../app/types/branded.js'
import {
  TEST_IPS,
  TEST_SSH_PRIVATE_KEY_INVALID,
  TEST_USERNAME
} from '../../../test-constants.js'
import { createMockDependencies, createMockStore } from '../../../test-utils.js'

/** A local port with nothing listening on it. */
const closedPort = async (): Promise<number> => {
  const server = createServer()
  await new Promise<void>((resolve) => {
    server.listen(0, TEST_IPS.LOCALHOST, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve()
    })
  })
  return port
}

describe('SSH transport socket opened before ssh2 takes it over', () => {
  it('is closed, and a refused connection is not uncaught, when ssh2 rejects the key', async () => {
    const port = await closedPort()
    const deps = createMockDependencies()
    deps.config.ssh.allowedSubnets = []
    deps.resolveHost = vi.fn((hostname: string) =>
      Promise.resolve({ ok: true as const, value: { hostname, addresses: [TEST_IPS.LOCALHOST] } }))
    const opened: Socket[] = []
    deps.connectSocket = (target: ResolvedSocketTarget) => {
      const socket = connectResolvedSocket(target) as Socket
      opened.push(socket)
      return socket
    }
    const uncaught = vi.fn()
    process.on('uncaughtException', uncaught)
    try {
      const service = new SSHServiceImpl(deps, createMockStore())

      const result = await service.connect({
        sessionId: createSessionId('transport-socket-errors'),
        host: 'target.example.test',
        port,
        username: TEST_USERNAME,
        privateKey: TEST_SSH_PRIVATE_KEY_INVALID
      })

      expect(result.ok).toBe(false)
      expect(opened).toHaveLength(1)
      await vi.waitFor(() => {
        expect(opened[0]?.destroyed).toBe(true)
      })
      // Let a refused connect surface if anything still listened for it
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(uncaught).not.toHaveBeenCalled()
    } finally {
      process.off('uncaughtException', uncaught)
    }
  })
})
