// tests/unit/security/telnet-session-credentials.vitest.ts
// Credentials an SSH route stored in the HTTP session (Basic Auth, server
// config, POST) are SSH-only. The telnet namespace never auto-connects with
// them, whatever the target: it asks the user and logs that it withheld them.
// The telnet page never carries the stored SSH target or autoConnect from them.

import { describe, it, expect, vi } from 'vitest'
import { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import { ServiceSocketAuthentication } from '../../../app/socket/adapters/service-socket-authentication.js'
import {
  createAdapterSharedState,
  type AdapterContext
} from '../../../app/socket/adapters/service-socket-shared.js'
import type { ServiceSocketPrompt } from '../../../app/socket/adapters/service-socket-prompt.js'
import { SOCKET_EVENTS } from '../../../app/constants/socket-events.js'
import type { ProtocolType, Services } from '../../../app/services/interfaces.js'
import type { Config } from '../../../app/types/config.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import { buildTempConfig } from '../../../app/connectionHandler.js'
import {
  createMockServices,
  createStructuredLoggerStub,
  type StructuredLoggerStub
} from '../../test-utils.js'
import { makeReq, type TestReq } from '../connection-handler/injection-test-helpers.js'
import {
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_SUBNETS,
  TEST_USERNAME
} from '../../test-constants.js'

const LISTED_HOST = 'ssh.internal.example'
const OUTSIDE_HOST = 'outside.example'
const TELNET_PORT = 23

type TestSession = Record<string, unknown>

const makeConfig = (configure: (config: Config) => void = () => undefined): Config => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  if (config.telnet !== undefined) {
    config.telnet.enabled = true
  }
  configure(config)
  return config
}

/** Allows LISTED_HOST for Basic Auth on the SSH side */
const listedHostConfig = (): Config =>
  makeConfig((config) => {
    config.ssh.basicAuthAllowedHosts = [`${LISTED_HOST}:${TELNET_PORT}`]
  })

/** Only ssh.allowedSubnets set: Basic Auth is kept for any target, checked at connect */
const subnetOnlyConfig = (): Config =>
  makeConfig((config) => {
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
  })

const basicAuthSession = (host: string): TestSession => ({
  usedBasicAuth: true,
  sshCredentials: { username: TEST_USERNAME, password: TEST_PASSWORD, host, port: TELNET_PORT }
})

const postSession = (host: string): TestSession => ({
  authMethod: 'POST',
  sshCredentials: { username: TEST_USERNAME, password: TEST_PASSWORD, host, port: TELNET_PORT }
})

const configCredentialSession = (host: string): TestSession => ({
  usedBasicAuth: true,
  sshCredentials: {
    username: TEST_USERNAME,
    password: TEST_PASSWORD,
    host,
    port: TEST_SSH.PORT,
    credentialSource: 'config'
  }
})

const makeTelnetService = (): NonNullable<Services['telnet']> => ({
  connect: vi.fn(() => Promise.resolve({ ok: true, value: { id: 'telnet-conn' } })),
  shell: vi.fn(),
  resize: vi.fn(),
  disconnect: vi.fn(() => Promise.resolve({ ok: true, value: undefined })),
  getConnectionStatus: vi.fn()
}) as unknown as NonNullable<Services['telnet']>

interface InitialAuthRun {
  readonly services: Services
  readonly context: AdapterContext
  readonly logger: StructuredLoggerStub
}

const runInitialAuth = (
  config: Config,
  session: TestSession,
  protocol: ProtocolType
): InitialAuthRun => {
  const services = createMockServices({ authSucceeds: true, sshConnectSucceeds: true }) as Services
  services.telnet = makeTelnetService()
  const req = { session }
  const logger = createStructuredLoggerStub()
  const context: AdapterContext = {
    socket: { id: 'socket-1', emit: vi.fn(), request: req } as unknown as AdapterContext['socket'],
    config,
    services,
    authPipeline: new UnifiedAuthPipeline(req as never, config, protocol),
    state: createAdapterSharedState(),
    protocol,
    debug: vi.fn(),
    logger
  }
  new ServiceSocketAuthentication(context, {} as ServiceSocketPrompt).checkInitialAuth()
  return { services, context, logger }
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => {
    setImmediate(resolve)
  })
}

const expectPromptedWithoutLogin = (run: InitialAuthRun): void => {
  const emit = run.context.socket.emit as ReturnType<typeof vi.fn>
  expect(emit).toHaveBeenCalledWith(SOCKET_EVENTS.AUTHENTICATION, { action: 'request_auth' })
  expect(emit).not.toHaveBeenCalledWith(
    SOCKET_EVENTS.AUTHENTICATION,
    expect.objectContaining({ action: 'auth_result', success: true })
  )
  expect(run.services.telnet?.connect).not.toHaveBeenCalled()
  expect(run.services.ssh.connect).not.toHaveBeenCalled()
  expect(run.services.auth.authenticate).not.toHaveBeenCalled()
}

describe('UnifiedAuthPipeline on the telnet namespace', () => {
  it.each([
    ['basicAuth', basicAuthSession(LISTED_HOST)],
    ['post', postSession(LISTED_HOST)],
    ['config', configCredentialSession(LISTED_HOST)]
  ] as const)('withholds %s session credentials and asks for a login', (source, session) => {
    const config = makeConfig((c) => {
      c.ssh.basicAuthAllowedHosts = [LISTED_HOST]
      c.ssh.host = LISTED_HOST
    })
    const pipeline = new UnifiedAuthPipeline({ session } as never, config, 'telnet')

    expect(pipeline.isAuthenticated()).toBe(false)
    expect(pipeline.getCredentials()).toBeNull()
    expect(pipeline.requiresAuthRequest()).toBe(true)
    expect(pipeline.getWithheldCredentialSource()).toBe(source)
  })

  it('reports nothing withheld when the session holds no credentials', () => {
    const pipeline = new UnifiedAuthPipeline({ session: {} } as never, makeConfig(), 'telnet')
    expect(pipeline.getWithheldCredentialSource()).toBeNull()
  })

  it('still uses Basic Auth credentials for an allowed target on the SSH namespace', () => {
    const pipeline = new UnifiedAuthPipeline(
      { session: basicAuthSession(LISTED_HOST) } as never,
      listedHostConfig()
    )
    expect(pipeline.isAuthenticated()).toBe(true)
    expect(pipeline.getWithheldCredentialSource()).toBeNull()
  })
})

describe('telnet auto-connect with a Basic Auth session', () => {
  it('does not log in to a target the SSH Basic Auth rules allow', async () => {
    const run = runInitialAuth(listedHostConfig(), basicAuthSession(LISTED_HOST), 'telnet')
    await flush()
    expectPromptedWithoutLogin(run)
  })

  it('does not log in to a target outside ssh.allowedSubnets', async () => {
    const run = runInitialAuth(subnetOnlyConfig(), basicAuthSession(OUTSIDE_HOST), 'telnet')
    await flush()
    expectPromptedWithoutLogin(run)
  })

  it('does not log in with server-configured credentials', async () => {
    const config = makeConfig((c) => {
      c.ssh.host = LISTED_HOST
    })
    const run = runInitialAuth(config, configCredentialSession(LISTED_HOST), 'telnet')
    await flush()
    expectPromptedWithoutLogin(run)
  })

  it('logs a policy_block event naming the source, without the credentials', async () => {
    const run = runInitialAuth(subnetOnlyConfig(), basicAuthSession(OUTSIDE_HOST), 'telnet')
    await flush()

    const entry = run.logger.entries.find((item) => item.entry.event === 'policy_block')
    expect(entry?.level).toBe('warn')
    expect(entry?.entry.context).toMatchObject({ reason: 'session_credentials_withheld' })
    expect(entry?.entry.data).toEqual({ protocol: 'telnet', credentialSource: 'basicAuth' })
    const logged = JSON.stringify(run.logger.entries)
    expect(logged).not.toContain(TEST_PASSWORD)
    expect(logged).not.toContain(OUTSIDE_HOST)
  })

  it('logs nothing withheld for a telnet socket with no session credentials', async () => {
    const run = runInitialAuth(makeConfig(), {}, 'telnet')
    await flush()
    expect(run.logger.entries.some((item) => item.entry.event === 'policy_block')).toBe(false)
  })

  it('leaves SSH auto-connect to an allowed Basic Auth target unchanged', async () => {
    const run = runInitialAuth(listedHostConfig(), basicAuthSession(LISTED_HOST), 'ssh')
    await vi.waitFor(() => {
      expect(run.services.ssh.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: LISTED_HOST })
      )
    })
    expect(run.services.telnet?.connect).not.toHaveBeenCalled()
  })
})

const sessionReq = (session: TestSession, path: string): TestReq => {
  const req = makeReq()
  req.session = session as TestReq['session']
  ;(req as { path: string }).path = path
  return req
}

describe('buildTempConfig on telnet pages with session credentials', () => {
  it.each([
    ['Basic Auth', basicAuthSession(OUTSIDE_HOST)],
    ['POST', postSession(OUTSIDE_HOST)]
  ])('carries neither the stored target nor autoConnect from a %s session', (_label, session) => {
    const tempConfig = buildTempConfig(sessionReq(session, '/'), makeConfig(), { protocol: 'telnet' })

    expect('ssh' in tempConfig).toBe(false)
    expect(tempConfig['autoConnect']).toBe(false)
    expect(JSON.stringify(tempConfig)).not.toContain(OUTSIDE_HOST)
  })

  it('still carries them on the SSH page', () => {
    const tempConfig = buildTempConfig(sessionReq(postSession(LISTED_HOST), '/'), makeConfig())
    expect(tempConfig['autoConnect']).toBe(true)
    expect(tempConfig['ssh']).toMatchObject({ host: LISTED_HOST })
  })
})
