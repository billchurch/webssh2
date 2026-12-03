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
import { createMockDependencies } from '../../../test-utils.js'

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

  it('passes the hostname through to the socket when allowedSubnets is unset', async () => {
    withTelnetSubnets(deps, [])
    const service = new TelnetServiceImpl(deps)

    const { socketHost } = await socketHostFor(service, TARGET_NAME)

    expect(socketHost).toBe(TARGET_NAME)
    expect(lookupMock).not.toHaveBeenCalled()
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
})
