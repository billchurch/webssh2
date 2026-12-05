// tests/unit/services/telnet/telnet-allowed-subnets.vitest.ts
// With telnet.allowedSubnets set, the telnet service resolves the target
// once and opens its socket to the address it checked.

import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest'
import * as net from 'node:net'
import * as dns from 'node:dns/promises'
import { TelnetServiceImpl } from '../../../../app/services/telnet/telnet-service.js'
import type { ProtocolConnection, ServiceDependencies } from '../../../../app/services/interfaces.js'
import { createSessionId } from '../../../../app/types/branded.js'
import type { Result } from '../../../../app/state/types.js'
import { TEST_IPS, TEST_SUBNETS } from '../../../test-constants.js'
import { createLookupOnlyResolver, createMockDependencies } from '../../../test-utils.js'

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn()
}))

// A name that the system resolver cannot answer: only the mocked lookup can
const TARGET_NAME = 'telnet-target.invalid'

const lookupMock = vi.mocked(dns.lookup) as unknown as Mock

const withTelnetSubnets = (deps: ServiceDependencies, subnets: string[]): void => {
  deps.config.telnet = {
    enabled: true,
    defaultPort: 23,
    timeout: 2000,
    term: 'vt100',
    auth: {
      loginPrompt: 'login:',
      passwordPrompt: 'Password:',
      failurePattern: 'Login incorrect',
      expectTimeout: 1000
    },
    allowedSubnets: subnets
  }
}

describe('telnet connect with telnet.allowedSubnets', () => {
  let server: net.Server
  let port: number
  let deps: ServiceDependencies

  beforeEach(async () => {
    lookupMock.mockReset()
    deps = createMockDependencies()
    // c-ares reports the name missing, so it reaches the mocked dns.lookup
    deps.resolveHost = createLookupOnlyResolver()
    server = net.createServer(socket => socket.end())
    await new Promise<void>(resolve => {
      server.listen(0, TEST_IPS.LOCALHOST, () => {
        port = (server.address() as net.AddressInfo).port
        resolve()
      })
    })
  })

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  const connect = (
    service: TelnetServiceImpl,
    host: string
  ): Promise<Result<ProtocolConnection>> =>
    service.connect({
      sessionId: createSessionId('telnet-subnet-session'),
      host,
      port,
      timeout: 2000,
      term: 'vt100'
    })

  // Connect, then return the host the socket was given; disconnects on success
  const socketHostFor = async (
    service: TelnetServiceImpl,
    host: string
  ): Promise<{ socketHost: unknown; result: Result<ProtocolConnection> }> => {
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect')
    try {
      const result = await connect(service, host)
      const options = connectSpy.mock.calls[0]?.[0] as { host?: unknown } | undefined
      if (result.ok) {
        await service.disconnect(result.value.id)
      }
      return { socketHost: options?.host, result }
    } finally {
      connectSpy.mockRestore()
    }
  }

  it('connects to the checked address and keeps the name on the connection', async () => {
    lookupMock.mockResolvedValue([
      { address: TEST_IPS.PUBLIC_DNS, family: 4 },
      { address: TEST_IPS.LOCALHOST, family: 4 }
    ])
    withTelnetSubnets(deps, [TEST_SUBNETS.LOCALHOST])
    const service = new TelnetServiceImpl(deps)

    const { socketHost, result } = await socketHostFor(service, TARGET_NAME)

    expect(socketHost).toBe(TEST_IPS.LOCALHOST)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.host).toBe(TARGET_NAME)
    }
  })

  it('resolves only once, so a different second answer has no effect', async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: TEST_IPS.LOCALHOST, family: 4 }])
      .mockResolvedValue([{ address: TEST_IPS.PUBLIC_DNS, family: 4 }])
    withTelnetSubnets(deps, [TEST_SUBNETS.LOCALHOST])
    const service = new TelnetServiceImpl(deps)

    const { socketHost, result } = await socketHostFor(service, TARGET_NAME)

    expect(result.ok).toBe(true)
    expect(socketHost).toBe(TEST_IPS.LOCALHOST)
    expect(lookupMock).toHaveBeenCalledTimes(1)
  })

  it('connects to an allowed IP literal without a lookup', async () => {
    withTelnetSubnets(deps, [TEST_SUBNETS.LOCALHOST])
    const service = new TelnetServiceImpl(deps)

    const { socketHost, result } = await socketHostFor(service, TEST_IPS.LOCALHOST)

    expect(result.ok).toBe(true)
    expect(socketHost).toBe(TEST_IPS.LOCALHOST)
    expect(lookupMock).not.toHaveBeenCalled()
  })

  it('without allowedSubnets, resolves the name once and connects through that answer', async () => {
    lookupMock.mockResolvedValue([{ address: TEST_IPS.LOCALHOST, family: 4 }])
    withTelnetSubnets(deps, [])
    const service = new TelnetServiceImpl(deps)

    // TARGET_NAME (.invalid) only resolves through the mocked lookup, so the
    // socket can only reach the test server through the replayed answer
    const { socketHost, result } = await socketHostFor(service, TARGET_NAME)

    expect(socketHost).toBe(TARGET_NAME)
    expect(result.ok).toBe(true)
    expect(lookupMock).toHaveBeenCalledTimes(1)
  })

  it('rejects when no resolved address is allowed', async () => {
    lookupMock.mockResolvedValue([{ address: TEST_IPS.PUBLIC_DNS, family: 4 }])
    withTelnetSubnets(deps, [TEST_SUBNETS.LOCALHOST])
    const service = new TelnetServiceImpl(deps)

    const result = await connect(service, TARGET_NAME)

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.message).toContain('not permitted by subnet policy')
    }
  })
  it('answers a name that does not resolve as it answers a forbidden one', async () => {
    withTelnetSubnets(deps, [TEST_SUBNETS.LOCALHOST])
    const service = new TelnetServiceImpl(deps)

    lookupMock.mockResolvedValue([{ address: TEST_IPS.PUBLIC_DNS, family: 4 }])
    const forbidden = await connect(service, TARGET_NAME)
    lookupMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'))
    const unresolved = await connect(service, TARGET_NAME)

    expect(forbidden.ok || unresolved.ok).toBe(false)
    if (!forbidden.ok && !unresolved.ok) {
      expect(unresolved.error.message).toBe(forbidden.error.message)
      expect(unresolved.error.message).not.toContain('ENOTFOUND')
    }
  })
})
