// tests/unit/socket/telnet-login-logging.vitest.ts
// Telnet sessions are logged as telnet. Opening the TCP connection is a
// session_start; auth_success or auth_failure is logged only when the
// automated login is seen to end.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServiceSocketAuthentication } from '../../../app/socket/adapters/service-socket-authentication.js'
import {
  createAdapterSharedState,
  type AdapterContext
} from '../../../app/socket/adapters/service-socket-shared.js'
import { TelnetAuthenticator, type TelnetLoginOutcome } from '../../../app/services/telnet/telnet-auth.js'
import { formatStructuredLog } from '../../../app/logging/formatter.js'
import {
  createMockServices,
  createMockSocketConfig,
  createStructuredLoggerStub,
  createTestLogin,
  type StructuredLoggerStub
} from '../../test-utils.js'
import type { Config } from '../../../app/types/config.js'
import type { Services, TelnetConnectionConfig } from '../../../app/services/interfaces.js'
import type { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import type { SshLogin } from '../../../app/validation/ssh-target.js'
import { TEST_PASSWORD, TEST_SSH, TEST_USERNAME } from '../../test-constants.js'

const TELNET_PORT = 23

interface Harness {
  readonly context: AdapterContext
  readonly logger: StructuredLoggerStub
  readonly loginResult: () => ((outcome: TelnetLoginOutcome) => void) | undefined
}

function setup(): Harness {
  const config = createMockSocketConfig() as Config
  const services = createMockServices({ authSucceeds: true }) as Services
  let telnetConfig: TelnetConnectionConfig | undefined
  services.telnet = {
    connect: vi.fn((cfg: TelnetConnectionConfig) => {
      telnetConfig = cfg
      return Promise.resolve({ ok: true, value: { id: 'telnet-conn' } })
    }),
    shell: vi.fn(),
    resize: vi.fn(),
    disconnect: vi.fn(() => Promise.resolve({ ok: true, value: undefined })),
    getConnectionStatus: vi.fn(() => ({ ok: true, value: null }))
  } as unknown as NonNullable<Services['telnet']>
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
      id: 'socket-telnet',
      emit: vi.fn(),
      request: { session: { save: vi.fn((cb: () => void) => cb()) } }
    } as unknown as AdapterContext['socket'],
    config,
    services,
    authPipeline: pipeline,
    state: createAdapterSharedState(),
    protocol: 'telnet',
    debug: vi.fn(),
    logger
  }
  return { context, logger, loginResult: () => telnetConfig?.onLoginResult }
}

const login = createTestLogin({
  username: TEST_USERNAME,
  host: TEST_SSH.HOST,
  port: TELNET_PORT,
  password: TEST_PASSWORD
})

const events = (logger: StructuredLoggerStub): string[] => logger.entries.map(({ entry }) => entry.event)

afterEach(() => {
  vi.useRealTimers()
})

describe('telnet login logging', () => {
  it('logs the TCP connection as a telnet session_start, not auth_success', async () => {
    const { context, logger } = setup()
    await new ServiceSocketAuthentication(context).handleAuthentication({ login }, 'client')

    expect(events(logger)).toContain('session_start')
    expect(events(logger)).not.toContain('auth_success')
    for (const { entry } of logger.entries) {
      expect(entry.context?.protocol).toBe('telnet')
    }
  })

  it('logs auth_failure when the login is seen to fail', async () => {
    const { context, logger, loginResult } = setup()
    await new ServiceSocketAuthentication(context).handleAuthentication({ login }, 'client')

    loginResult()?.('failed')
    const failure = logger.entries.find(({ entry }) => entry.event === 'auth_failure')
    expect(failure?.entry.context).toMatchObject({ protocol: 'telnet', status: 'failure' })
    expect(events(logger)).not.toContain('auth_success')
  })

  it('logs auth_success when the login is seen to succeed', async () => {
    const { context, logger, loginResult } = setup()
    await new ServiceSocketAuthentication(context).handleAuthentication({ login }, 'client')

    loginResult()?.('authenticated')
    const success = logger.entries.find(({ entry }) => entry.event === 'auth_success')
    expect(success?.entry.context).toMatchObject({ protocol: 'telnet', status: 'success' })
  })

  it('accepts telnet as a log record protocol', () => {
    const result = formatStructuredLog({
      level: 'info',
      event: 'session_start',
      context: { protocol: 'telnet' }
    })
    expect(result.ok && (JSON.parse(result.value) as { protocol: string }).protocol).toBe('telnet')
  })
})

const options = (onResult: (outcome: TelnetLoginOutcome) => void): ConstructorParameters<typeof TelnetAuthenticator>[0] => ({
  username: TEST_USERNAME,
  password: TEST_PASSWORD,
  loginPrompt: /login:\s*$/,
  passwordPrompt: /[Pp]assword:\s*$/,
  failurePattern: /Login incorrect/,
  expectTimeout: 10_000,
  onResult
})

const runLogin = (auth: TelnetAuthenticator, reply: string): void => {
  auth.processData(Buffer.from('login: '))
  auth.processData(Buffer.from('Password: '))
  auth.processData(Buffer.from(reply))
}

describe('TelnetAuthenticator login result', () => {
  it('reports a failed login once', () => {
    const onResult = vi.fn()
    const auth = new TelnetAuthenticator(options(onResult))
    runLogin(auth, 'Login incorrect\r\n')
    expect(onResult).toHaveBeenCalledTimes(1)
    expect(onResult).toHaveBeenCalledWith('failed')
    auth.destroy()
  })

  it('reports a login that settles without a failure message', () => {
    vi.useFakeTimers()
    const onResult = vi.fn()
    const auth = new TelnetAuthenticator(options(onResult))
    runLogin(auth, '$ ')
    expect(onResult).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(onResult).toHaveBeenCalledWith('authenticated')
    auth.destroy()
  })
})
