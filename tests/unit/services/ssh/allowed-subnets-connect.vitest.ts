// tests/unit/services/ssh/allowed-subnets-connect.vitest.ts
// With ssh.allowedSubnets set, the SSH service resolves the target once and
// connects to the address it checked, never handing the name back to ssh2.

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import * as dns from 'node:dns/promises'
import { Client as SSH2Client } from 'ssh2'
import { PassThrough } from 'node:stream'
import type { ResolvedSocketTarget } from '../../../../app/ssh/bounded-resolver.js'
import type { Socket as SocketIoSocket } from 'socket.io'
import { SSHServiceImpl } from '../../../../app/services/ssh/ssh-service.js'
import type { SSHConfig } from '../../../../app/services/interfaces.js'
import type { HostKeyService } from '../../../../app/services/host-key/host-key-service.js'
import { createHostKeyVerifier } from '../../../../app/services/host-key/host-key-verifier.js'
import { createSessionId } from '../../../../app/types/branded.js'
import {
  TEST_USERNAME,
  TEST_PASSWORD,
  TEST_SSH,
  TEST_IPS,
  TEST_SUBNETS
} from '../../../test-constants.js'
import { createLookupOnlyResolver, createMockDependencies, createMockStore } from '../../../test-utils.js'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn()
}))

vi.mock('ssh2', () => ({
  Client: vi.fn(function () {
    return { connect: vi.fn(), on: vi.fn(), once: vi.fn(), end: vi.fn() }
  })
}))

vi.mock('../../../../app/services/host-key/host-key-verifier.js', () => ({
  createHostKeyVerifier: vi.fn(() => vi.fn())
}))

const TARGET_NAME = 'target.example.test'

interface ConnectRecorder {
  connect: Mock
}

const lookupMock = vi.mocked(dns.lookup) as unknown as Mock

const answer = (...addresses: string[]): Array<{ address: string; family: number }> =>
  addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }))

const sshConfig = (host: string, overrides?: Partial<SSHConfig>): SSHConfig => ({
  sessionId: createSessionId('subnet-session'),
  host,
  port: TEST_SSH.PORT,
  username: TEST_USERNAME,
  password: TEST_PASSWORD,
  ...overrides
})

describe('SSH connect with ssh.allowedSubnets', () => {
  let client: ConnectRecorder
  let deps: ReturnType<typeof createMockDependencies>

  const buildService = (subnets: string[], hostKeyService?: HostKeyService): SSHServiceImpl => {
    deps.config.ssh.allowedSubnets = subnets
    return new SSHServiceImpl(deps, createMockStore(), hostKeyService)
  }

  // Start a connect and return the host ssh2 was given (or undefined when
  // the service refused before calling ssh2)
  const connectedHost = async (
    service: SSHServiceImpl,
    config: SSHConfig
  ): Promise<{ host: string | undefined; error: string | undefined }> => {
    vi.useFakeTimers()
    try {
      const pending = service.connect(config)
      await vi.advanceTimersByTimeAsync(0)
      const call = client.connect.mock.calls[0] as [{ host: string }] | undefined
      await vi.advanceTimersByTimeAsync(deps.config.ssh.readyTimeout + 1)
      const result = await pending
      return {
        host: call?.[0].host,
        error: result.ok ? undefined : result.error.message
      }
    } finally {
      vi.useRealTimers()
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    lookupMock.mockReset()
    deps = createMockDependencies()
    // c-ares reports the name missing, so it reaches the mocked dns.lookup
    deps.resolveHost = createLookupOnlyResolver()
    const instance = { connect: vi.fn(), on: vi.fn(), once: vi.fn(), end: vi.fn() }
    client = instance
    ;(SSH2Client as unknown as Mock).mockImplementation(function () {
      return instance
    })
  })

  it('connects to the checked address, not the hostname', async () => {
    lookupMock.mockResolvedValue(answer(TEST_IPS.PRIVATE_10))
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TEST_IPS.PRIVATE_10)
  })

  it('connects to an allowed address when the name also resolves to a disallowed one', async () => {
    lookupMock.mockResolvedValue(answer(TEST_IPS.PUBLIC_DNS, TEST_IPS.PRIVATE_10))
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TEST_IPS.PRIVATE_10)
  })

  it('keeps the resolver order among allowed addresses', async () => {
    lookupMock.mockResolvedValue(
      answer(TEST_IPS.PUBLIC_DNS, TEST_IPS.PRIVATE_10_ALT, TEST_IPS.PRIVATE_10)
    )
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TEST_IPS.PRIVATE_10_ALT)
  })

  it('resolves only once, so a different second answer has no effect', async () => {
    lookupMock
      .mockResolvedValueOnce(answer(TEST_IPS.PRIVATE_10))
      .mockResolvedValue(answer(TEST_IPS.PUBLIC_DNS))
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TEST_IPS.PRIVATE_10)
    expect(lookupMock).toHaveBeenCalledTimes(1)
  })

  it('rejects when no resolved address is allowed', async () => {
    lookupMock.mockResolvedValue(answer(TEST_IPS.PUBLIC_DNS, TEST_IPS.PRIVATE_172))
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host, error } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBeUndefined()
    expect(error).toBe(`Connection to host ${TARGET_NAME} is not permitted`)
  })

  it('rejects when resolution fails, with the same answer as for a forbidden address', async () => {
    lookupMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'))
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host, error } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBeUndefined()
    expect(error).toBe(`Connection to host ${TARGET_NAME} is not permitted`)
    expect(error).not.toContain('ENOTFOUND')
  })

  it('connects to an allowed IPv6 address', async () => {
    lookupMock.mockResolvedValue(
      answer(TEST_IPS.DOCUMENTATION_V6_DIFF, TEST_IPS.DOCUMENTATION_V6)
    )
    const service = buildService([TEST_SUBNETS.DOCUMENTATION_V6])

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TEST_IPS.DOCUMENTATION_V6)
  })

  it('unwraps an IPv4-mapped IPv6 answer before checking and connecting', async () => {
    lookupMock.mockResolvedValue(answer(`::ffff:${TEST_IPS.PRIVATE_10}`))
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TEST_IPS.PRIVATE_10)
  })

  it('passes an allowed IP literal through without a lookup', async () => {
    const service = buildService([TEST_SUBNETS.PRIVATE_10])

    const { host } = await connectedHost(service, sshConfig(TEST_IPS.PRIVATE_10))

    expect(host).toBe(TEST_IPS.PRIVATE_10)
    expect(lookupMock).not.toHaveBeenCalled()
  })

  it('without allowedSubnets, resolves a name once and hands ssh2 a socket to those addresses', async () => {
    lookupMock.mockResolvedValue(answer(TEST_IPS.PRIVATE_10, TEST_IPS.DOCUMENTATION_V6))
    deps.config.ssh.allowedSubnets = undefined
    const connectSocket = vi.fn(() => new PassThrough())
    deps.connectSocket = connectSocket
    const service = new SSHServiceImpl(deps, createMockStore())

    const { host } = await connectedHost(service, sshConfig(TARGET_NAME))

    expect(host).toBe(TARGET_NAME)
    expect(lookupMock).toHaveBeenCalledTimes(1)
    expect(connectSocket).toHaveBeenCalledTimes(1)
    const target = connectSocket.mock.calls[0]?.[0] as unknown as ResolvedSocketTarget
    expect(target.host).toBe(TARGET_NAME)
    // The socket's lookup replays the first answer instead of resolving again
    const replayed = await new Promise<unknown>((resolve) => {
      target.lookup(TARGET_NAME, { all: true }, (_error, addresses) => {
        resolve(addresses)
      })
    })
    expect(replayed).toEqual(answer(TEST_IPS.PRIVATE_10, TEST_IPS.DOCUMENTATION_V6))
    expect(lookupMock).toHaveBeenCalledTimes(1)
    const call = client.connect.mock.calls[0] as [{ sock?: unknown }] | undefined
    expect(call?.[0].sock).toBeInstanceOf(PassThrough)
  })

  it('without allowedSubnets, connects to an IP literal directly, with no lookup or socket', async () => {
    deps.config.ssh.allowedSubnets = undefined
    const connectSocket = vi.fn(() => new PassThrough())
    deps.connectSocket = connectSocket
    const service = new SSHServiceImpl(deps, createMockStore())

    const { host } = await connectedHost(service, sshConfig(TEST_IPS.PRIVATE_10))

    expect(host).toBe(TEST_IPS.PRIVATE_10)
    expect(lookupMock).not.toHaveBeenCalled()
    expect(connectSocket).not.toHaveBeenCalled()
  })

  it('keys host-key verification by the hostname, not the address', async () => {
    lookupMock.mockResolvedValue(answer(TEST_IPS.PRIVATE_10))
    const serverKeyAlgorithms = vi.fn((): string[] => [])
    const hostKeyService = { isEnabled: true, serverKeyAlgorithms } as unknown as HostKeyService
    const service = buildService([TEST_SUBNETS.PRIVATE_10], hostKeyService)
    const socket = {} as unknown as SocketIoSocket

    vi.useFakeTimers()
    try {
      const pending = service.connect(sshConfig(TARGET_NAME, { socket }))
      await vi.advanceTimersByTimeAsync(0)

      expect(client.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: TEST_IPS.PRIVATE_10 })
      )
      expect(createHostKeyVerifier).toHaveBeenCalledWith(
        expect.objectContaining({ host: TARGET_NAME, port: TEST_SSH.PORT })
      )
      expect(serverKeyAlgorithms).toHaveBeenCalledWith(TARGET_NAME, TEST_SSH.PORT)

      await vi.advanceTimersByTimeAsync(deps.config.ssh.readyTimeout + 1)
      await pending
    } finally {
      vi.useRealTimers()
    }
  })
})
