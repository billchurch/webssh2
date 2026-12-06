// tests/unit/security/declined-stored-login.vitest.ts
// A page served after a cross-site request that left the session as it was
// declines the session's stored login (#721): the page shows none of it, its
// socket sends `storedLogin: false`, and that socket asks for credentials
// and takes none of the session's env vars.

import { describe, it, expect, vi } from 'vitest'
import type { Request } from 'express'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import { processAuthParameters, type AuthSession } from '../../../app/auth/auth-utils.js'
import { pageDeclinesStoredLogin } from '../../../app/socket/adapters/service-socket-adapter.js'
import { buildTerminalDefaults } from '../../../app/socket/adapters/ssh-config.js'
import {
  createAdapterSharedState,
  type AdapterContext
} from '../../../app/socket/adapters/service-socket-shared.js'
import { buildTempConfig } from '../../../app/connectionHandler.js'
import { createMockServices, createStructuredLoggerStub } from '../../test-utils.js'
import type { Services } from '../../../app/services/interfaces.js'
import {
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../../test-constants.js'

const config = (() => {
  const c = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  c.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  return c
})()

/** A session holding a Basic Auth login for TEST_SSH.HOST, and env vars */
const loggedInSession = (): AuthSession => ({
  sshCredentials: {
    username: TEST_USERNAME,
    password: TEST_PASSWORD,
    host: TEST_SSH.HOST,
    port: TEST_SSH.PORT,
    term: 'xterm'
  },
  usedBasicAuth: true,
  envVars: { LANG: 'C' }
})

const contextFor = (session: AuthSession, declineStoredLogin: boolean): AdapterContext => {
  const req = { session }
  return {
    socket: { id: 'socket-1', emit: vi.fn(), request: req } as unknown as AdapterContext['socket'],
    config,
    services: createMockServices() as Services,
    authPipeline: new UnifiedAuthPipeline(req as never, config, 'ssh', { declineStoredLogin }),
    state: createAdapterSharedState(),
    protocol: 'ssh',
    debug: vi.fn(),
    logger: createStructuredLoggerStub()
  }
}

describe('pageDeclinesStoredLogin', () => {
  it('is true only for storedLogin: false in the auth payload', () => {
    expect(pageDeclinesStoredLogin({ storedLogin: false })).toBe(true)
    expect(pageDeclinesStoredLogin({ token: 'a', storedLogin: false })).toBe(true)
  })

  it('is false for anything else', () => {
    for (const auth of [
      undefined,
      null,
      'storedLogin',
      {},
      { token: 'a' },
      { storedLogin: true },
      { storedLogin: 'false' },
      { storedLogin: 0 },
      Object.create({ storedLogin: false }) as unknown
    ]) {
      expect(pageDeclinesStoredLogin(auth)).toBe(false)
    }
  })
})

describe('UnifiedAuthPipeline with a declined stored login', () => {
  it('uses the stored login when the page did not decline it', () => {
    const pipeline = new UnifiedAuthPipeline({ session: loggedInSession() } as never, config)
    expect(pipeline.isAuthenticated()).toBe(true)
    expect(pipeline.usesSessionEnv()).toBe(true)
  })

  it('asks the client for credentials, withholding nothing it logs as a policy block', () => {
    const pipeline = new UnifiedAuthPipeline({ session: loggedInSession() } as never, config, 'ssh', {
      declineStoredLogin: true
    })
    expect(pipeline.isAuthenticated()).toBe(false)
    expect(pipeline.getCredentials()).toBeNull()
    expect(pipeline.requiresAuthRequest()).toBe(true)
    expect(pipeline.getWithheldCredentialSource()).toBeNull()
    expect(pipeline.usesSessionEnv()).toBe(false)
  })
})

describe('buildTerminalDefaults', () => {
  it('takes the session env vars on a normal socket', () => {
    expect(buildTerminalDefaults(undefined, contextFor(loggedInSession(), false)).env)
      .toEqual({ LANG: 'C' })
  })

  it('takes none on a socket whose page declined the stored login', () => {
    expect(buildTerminalDefaults(undefined, contextFor(loggedInSession(), true)).env).toEqual({})
  })
})

describe('processAuthParameters keepSessionEnv', () => {
  it('clears the session env vars by default (#586)', () => {
    const session = loggedInSession()
    processAuthParameters({}, session)
    expect(session.envVars).toBeUndefined()
  })

  it('leaves them, and still ignores env, with keepSessionEnv', () => {
    const session = loggedInSession()
    processAuthParameters({ env: 'FOO:bar' }, session, { keepSessionEnv: true })
    expect(session.envVars).toEqual({ LANG: 'C' })
  })

  it('a credentialed request still replaces them', () => {
    const session = loggedInSession()
    processAuthParameters({ env: 'FOO:bar' }, session, { acceptEnv: true, keepSessionEnv: true })
    expect(session.envVars).toEqual({ FOO: 'bar' })
  })
})

const pageRequest = (): Request & { session: AuthSession } =>
  ({
    path: `/host/${TEST_SSH.HOST}`,
    protocol: 'https',
    get: ((key: string) => (key === 'host' ? TEST_SSH.HOST : undefined)) as Request['get'],
    session: loggedInSession()
  }) as unknown as Request & { session: AuthSession }

describe('buildTempConfig with declineStoredLogin', () => {
  it('a normal page shows the stored target and connects on load', () => {
    const temp = buildTempConfig(pageRequest(), config, {}) as Record<string, unknown>
    expect(temp['autoConnect']).toBe(true)
    expect(temp['ssh']).toMatchObject({ host: TEST_SSH.HOST })
    expect((temp['socket'] as Record<string, unknown>)['storedLogin']).toBeUndefined()
  })

  it('a declining page shows no stored target, opens the form and tells its socket', () => {
    const temp = buildTempConfig(pageRequest(), config, {
      autoConnect: false,
      declineStoredLogin: true
    }) as Record<string, unknown>
    expect(temp['autoConnect']).toBe(false)
    expect(temp['ssh']).toEqual({ sshterm: config.ssh.term })
    expect((temp['socket'] as Record<string, unknown>)['storedLogin']).toBe(false)
    expect(JSON.stringify(temp)).not.toContain(TEST_PASSWORD)
  })
})
