// tests/unit/socket/reauth-log-identity.vitest.ts
// A failed login on a socket with an established one does not rewrite the
// user and target its records carry; a successful one does.

import { describe, expect, it, vi } from 'vitest'
import { ServiceSocketAuthentication } from '../../../app/socket/adapters/service-socket-authentication.js'
import {
  createAdapterSharedState,
  type AdapterContext
} from '../../../app/socket/adapters/service-socket-shared.js'
import { buildSocketLogContext } from '../../../app/logging/socket-logger.js'
import {
  createMockServices,
  createMockSocketConfig,
  createStructuredLoggerStub,
  createTestLogin,
  type StructuredLoggerStub
} from '../../test-utils.js'
import type { Config } from '../../../app/types/config.js'
import type { SSHConnection, Services } from '../../../app/services/interfaces.js'
import type { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import type { SshLogin } from '../../../app/validation/ssh-target.js'
import { INVALID_USERNAME, TEST_PASSWORD, TEST_SSH, TEST_USERNAME } from '../../test-constants.js'

const OTHER_HOST = 'other.example'

const loginAs = (username: string, host: string): { login: SshLogin } => ({
  login: createTestLogin({ username, host, port: TEST_SSH.PORT, password: TEST_PASSWORD })
})

function setup(): { context: AdapterContext; logger: StructuredLoggerStub; services: Services } {
  const services = createMockServices({ authSucceeds: true, sshConnectSucceeds: true }) as Services
  let connections = 0
  vi.mocked(services.ssh.connect).mockImplementation((sshConfig) => {
    connections += 1
    if (connections > 1) {
      return Promise.resolve({ ok: false as const, error: new Error('All configured authentication methods failed') })
    }
    const connection: SSHConnection = {
      id: 'conn-1' as SSHConnection['id'],
      sessionId: sshConfig.sessionId,
      client: {} as SSHConnection['client'],
      status: 'connected',
      createdAt: 0,
      lastActivity: 0,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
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
  const logger = createStructuredLoggerStub()
  const context: AdapterContext = {
    socket: {
      id: 'socket-reauth',
      emit: vi.fn(),
      request: { session: { save: vi.fn((cb: () => void) => cb()) } }
    } as unknown as AdapterContext['socket'],
    config: createMockSocketConfig() as Config,
    services,
    authPipeline: pipeline,
    state: createAdapterSharedState(),
    protocol: 'ssh',
    debug: vi.fn(),
    logger
  }
  return { context, logger, services }
}

describe('socket log identity across logins', () => {
  it('keeps the established user and target after a failed second login', async () => {
    const { context, logger } = setup()
    const auth = new ServiceSocketAuthentication(context)
    await auth.handleAuthentication(loginAs(TEST_USERNAME, TEST_SSH.HOST), 'client')
    await auth.handleAuthentication(loginAs(INVALID_USERNAME, OTHER_HOST), 'client')

    const failure = logger.entries.find(
      ({ entry }) => entry.event === 'auth_failure' || entry.event === 'connection_failure'
    )
    expect(failure?.entry.context).toMatchObject({ username: TEST_USERNAME, targetHost: TEST_SSH.HOST })
    expect(failure?.entry.data).toMatchObject({ requested_username: INVALID_USERNAME, host: OTHER_HOST })

    const later = buildSocketLogContext(context, 'ssh_command')
    expect(later).toMatchObject({ username: TEST_USERNAME, targetHost: TEST_SSH.HOST })
  })

  it('takes the new user and target once a login succeeds', async () => {
    const { context, services } = setup()
    vi.mocked(services.ssh.connect).mockImplementation((sshConfig) =>
      Promise.resolve({
        ok: true as const,
        value: {
          id: `conn-${sshConfig.host}` as SSHConnection['id'],
          sessionId: sshConfig.sessionId,
          client: {} as SSHConnection['client'],
          status: 'connected',
          createdAt: 0,
          lastActivity: 0,
          host: sshConfig.host,
          port: sshConfig.port
        }
      })
    )
    const auth = new ServiceSocketAuthentication(context)
    await auth.handleAuthentication(loginAs(TEST_USERNAME, TEST_SSH.HOST), 'client')
    await auth.handleAuthentication(loginAs(INVALID_USERNAME, OTHER_HOST), 'client')

    expect(buildSocketLogContext(context, 'ssh_command')).toMatchObject({
      username: INVALID_USERNAME,
      targetHost: OTHER_HOST
    })
  })
})
