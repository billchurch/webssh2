// tests/unit/socket/service-socket-connection-info.vitest.ts
// The opt-in 'connection-info' event after an SSH login (#679).

import { describe, expect, it, vi } from 'vitest'
import { ServiceSocketAuthentication } from '../../../app/socket/adapters/service-socket-authentication.js'
import {
  createAdapterSharedState,
  type AdapterContext
} from '../../../app/socket/adapters/service-socket-shared.js'
import { SOCKET_EVENTS } from '../../../app/constants/socket-events.js'
import {
  createMockServices,
  createMockSocketConfig,
  createStructuredLoggerStub,
  createTestLogin
} from '../../test-utils.js'
import type { Config } from '../../../app/types/config.js'
import type { SSHConnection, Services } from '../../../app/services/interfaces.js'
import type { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import type { NegotiatedAlgorithmSet } from '../../../app/services/ssh/algorithm-audit.js'
import type { AuthenticateRequest } from '../../../app/validation/socket/types.js'
import type { SshLogin } from '../../../app/validation/ssh-target.js'
import { TEST_PASSWORD, TEST_SSH, TEST_USERNAME } from '../../test-constants.js'

const negotiated: NegotiatedAlgorithmSet = {
  kex: 'curve25519-sha256',
  serverHostKey: 'ssh-ed25519',
  cipher: 'chacha20-poly1305@openssh.com',
  mac: null,
  compress: 'none'
}

const request: AuthenticateRequest = {
  login: createTestLogin({
    username: TEST_USERNAME,
    host: TEST_SSH.HOST,
    port: TEST_SSH.PORT,
    password: TEST_PASSWORD
  })
}

function setup(options: {
  connectionInfo: boolean | undefined
  negotiated?: NegotiatedAlgorithmSet
  protocol?: 'ssh' | 'telnet'
}): AdapterContext {
  const base = createMockSocketConfig() as Config
  const config: Config = {
    ...base,
    options: {
      ...base.options,
      ...(options.connectionInfo === undefined ? {} : { connectionInfo: options.connectionInfo })
    }
  }
  const services = createMockServices({ authSucceeds: true, sshConnectSucceeds: true }) as Services
  const connect = vi.mocked(services.ssh.connect)
  connect.mockImplementation((sshConfig) => {
    const connection: SSHConnection = {
      id: 'conn-1' as SSHConnection['id'],
      sessionId: sshConfig.sessionId,
      client: {} as SSHConnection['client'],
      status: 'connected',
      createdAt: 0,
      lastActivity: 0,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      ...(options.negotiated === undefined ? {} : { negotiated: options.negotiated })
    }
    return Promise.resolve({ ok: true as const, value: connection })
  })
  let stored: SshLogin | null = null
  const pipeline = {
    getAuthMethod: vi.fn(() => 'manual'),
    isAuthenticated: vi.fn(() => false),
    requiresAuthRequest: vi.fn(() => true),
    setManualCredentials: vi.fn((login: SshLogin) => {
      stored = login
    }),
    getCredentials: vi.fn(() => stored),
    getWithheldCredentialSource: vi.fn(() => null)
  } as unknown as UnifiedAuthPipeline
  const socket = {
    id: 'socket-1',
    emit: vi.fn(),
    request: { session: { save: vi.fn((cb: () => void) => cb()) } }
  } as unknown as AdapterContext['socket']
  return {
    socket,
    config,
    services,
    authPipeline: pipeline,
    state: createAdapterSharedState(),
    protocol: options.protocol ?? 'ssh',
    debug: vi.fn(),
    logger: createStructuredLoggerStub()
  }
}

function connectionInfoEmits(context: AdapterContext): unknown[] {
  return vi
    .mocked(context.socket.emit)
    .mock.calls.filter(([event]) => event === SOCKET_EVENTS.CONNECTION_INFO)
    .map(([, payload]) => payload)
}

describe('ServiceSocketAuthentication - connection-info', () => {
  it('emits the negotiated kex, host key, cipher and tag after login when enabled', async () => {
    const context = setup({ connectionInfo: true, negotiated })
    await new ServiceSocketAuthentication(context).handleAuthentication(request, 'client')

    expect(connectionInfoEmits(context)).toEqual([
      {
        kex: 'curve25519-sha256',
        serverHostKey: 'ssh-ed25519',
        cipher: 'chacha20-poly1305@openssh.com',
        tag: 'classical'
      }
    ])
    const events = vi.mocked(context.socket.emit).mock.calls.map(([event]) => event)
    expect(events.indexOf(SOCKET_EVENTS.CONNECTION_INFO)).toBeGreaterThan(
      events.indexOf(SOCKET_EVENTS.AUTHENTICATION)
    )
  })

  it.each([false, undefined])('emits nothing when options.connectionInfo is %j', async (value) => {
    const context = setup({ connectionInfo: value, negotiated })
    await new ServiceSocketAuthentication(context).handleAuthentication(request, 'client')
    expect(connectionInfoEmits(context)).toEqual([])
  })

  it('emits nothing when the handshake left no negotiated set', async () => {
    const context = setup({ connectionInfo: true })
    await new ServiceSocketAuthentication(context).handleAuthentication(request, 'client')
    expect(connectionInfoEmits(context)).toEqual([])
  })
})
