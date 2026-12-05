// tests/unit/security/basic-auth-allowed-hosts.vitest.ts
// HTTP Basic Auth credentials may be kept for an auto-connect only to an
// allowed target: ssh.basicAuthAllowedHosts, else ssh.host/ssh.port, else any
// target when ssh.allowedSubnets is set. Anything else gets the login form.

import { describe, it, expect, vi } from 'vitest'
import express, { type Application, type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'
import { createRoutesV2 } from '../../../app/routes/routes-v2.js'
import { createBodyParserMiddleware } from '../../../app/middleware/body-parser.middleware.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import {
  isBasicAuthTargetAllowed,
  parseAllowedHostEntry,
  parseBasicAuthAllowedHosts
} from '../../../app/auth/basic-auth-target.js'
import type { Config } from '../../../app/types/config.js'
import { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import { ServiceSocketAuthentication } from '../../../app/socket/adapters/service-socket-authentication.js'
import {
  createAdapterSharedState,
  type AdapterContext
} from '../../../app/socket/adapters/service-socket-shared.js'
import type { ServiceSocketPrompt } from '../../../app/socket/adapters/service-socket-prompt.js'
import { SOCKET_EVENTS } from '../../../app/constants/socket-events.js'
import type { Services } from '../../../app/services/interfaces.js'
import { createMockServices, createStructuredLoggerStub } from '../../test-utils.js'
import {
  TEST_IPS,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SOCKET_CONSTANTS,
  TEST_SUBNETS,
  TEST_USERNAME
} from '../../test-constants.js'

const LISTED_HOST = 'ssh.internal.example'
const OTHER_HOST = 'attacker.example'
const DEFAULT_PORT = 22
const ALT_PORT = 2222
const TARGET_IP = TEST_SOCKET_CONSTANTS.TARGET_HOST
const ULA = TEST_IPS.UNIQUE_LOCAL_V6
const ULA_ALT = TEST_IPS.UNIQUE_LOCAL_V6_ALT

type TestSession = Record<string, unknown>

function makeConfig(ssh: Partial<Config['ssh']> = {}): Config {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  Object.assign(config.ssh, { port: DEFAULT_PORT }, ssh)
  return config
}

function makeApp(config: Config, session: TestSession): Application {
  const app = express()
  app.use((req: Request, _res: Response, next: NextFunction) => {
    ;(req as unknown as { session: TestSession }).session = session
    next()
  })
  app.use(createBodyParserMiddleware())
  app.use('/ssh', createRoutesV2(config))
  return app
}

const injectedConfig = (html: string): Record<string, unknown> => {
  const match = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/.exec(html)
  return JSON.parse(match?.[1] ?? 'null') as Record<string, unknown>
}

const allowedHosts = (config: Record<string, unknown>): unknown =>
  (config['ssh'] as Record<string, unknown> | undefined)?.['basicAuthAllowedHosts']

describe('parseAllowedHostEntry', () => {
  it.each([
    ['host.example', { host: 'host.example', port: DEFAULT_PORT }],
    ['  host.example  ', { host: 'host.example', port: DEFAULT_PORT }],
    ['host.example:2222', { host: 'host.example', port: ALT_PORT }],
    [TARGET_IP, { host: TARGET_IP, port: DEFAULT_PORT }],
    [`${TARGET_IP}:${ALT_PORT}`, { host: TARGET_IP, port: ALT_PORT }],
    ['::1', { host: '::1', port: DEFAULT_PORT }],
    [ULA, { host: ULA, port: DEFAULT_PORT }],
    [`[${ULA}]`, { host: ULA, port: DEFAULT_PORT }],
    [`[${ULA}]:${ALT_PORT}`, { host: ULA, port: ALT_PORT }]
  ])('parses %j', (raw, expected) => {
    expect(parseAllowedHostEntry(raw, DEFAULT_PORT)).toEqual({ ok: true, value: expected })
  })

  it.each([
    [''],
    ['   '],
    ['host.example:'],
    ['host.example:0'],
    ['host.example:65536'],
    ['host.example:22abc'],
    [`[${ULA}]:`],
    ['[]'],
    [TEST_SUBNETS.PRIVATE_10],
    ['*.example'],
    ['bad host'],
    [42],
    [null]
  ])('rejects %j', (raw) => {
    expect(parseAllowedHostEntry(raw, DEFAULT_PORT).ok).toBe(false)
  })
})

describe('parseBasicAuthAllowedHosts', () => {
  it('keeps valid entries, drops invalid ones and warns for each', () => {
    const result = parseBasicAuthAllowedHosts(['a.example', 'a.example:x', ' b.example:2222 ', 7])
    expect(result.hosts).toEqual(['a.example', 'b.example:2222'])
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings[0]).toContain('ssh.basicAuthAllowedHosts')
  })

  it('accepts a comma-separated string', () => {
    expect(parseBasicAuthAllowedHosts('a.example, b.example:2222,').hosts).toEqual([
      'a.example',
      'b.example:2222'
    ])
  })

  it('fails closed on a value that is not a list: no target, one warning', () => {
    expect(parseBasicAuthAllowedHosts({ host: 'a' })).toEqual({
      hosts: [],
      warnings: [expect.stringContaining('expected an array') as string]
    })
  })

  it('fails closed when every entry is invalid: no target, a warning each and one overall', () => {
    const result = parseBasicAuthAllowedHosts(['*.corp.example', TEST_SUBNETS.PRIVATE_10])
    expect(result.hosts).toEqual([])
    expect(result.warnings).toHaveLength(3)
    expect(result.warnings[2]).toContain('no target is allowed')
  })

  it.each([[undefined], [null], [[]], [''], [' , '], [['', '  ']]])(
    'treats %j as unset',
    (raw) => {
      expect(parseBasicAuthAllowedHosts(raw)).toEqual({ hosts: undefined, warnings: [] })
    }
  )
})

describe('WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS', () => {
  it('maps a comma-separated list', () => {
    const config = mapEnvironmentVariables({
      WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: 'a.example, b.example:2222'
    })
    expect(allowedHosts(config)).toEqual(['a.example', 'b.example:2222'])
  })

  it('maps a JSON array', () => {
    const config = mapEnvironmentVariables({
      WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: `["a.example","[${ULA}]:${ALT_PORT}"]`
    })
    expect(allowedHosts(config)).toEqual(['a.example', `[${ULA}]:${ALT_PORT}`])
  })

  it('drops invalid entries and fires the warning hook for each', () => {
    const onBasicAuthHostsWarning = vi.fn()
    const config = mapEnvironmentVariables(
      { WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: `a.example,${TEST_SUBNETS.PRIVATE_10},b.example:99999` },
      { onBasicAuthHostsWarning }
    )
    expect(allowedHosts(config)).toEqual(['a.example'])
    expect(onBasicAuthHostsWarning).toHaveBeenCalledTimes(2)
  })

  it('leaves the setting out when the variable is unset or empty', () => {
    expect(allowedHosts(mapEnvironmentVariables({}))).toBeUndefined()
    expect(allowedHosts(mapEnvironmentVariables({ WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: '' }))).toBeUndefined()
  })

  it('maps a list with no valid entry to an empty list that allows nothing', () => {
    const config = mapEnvironmentVariables({ WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: '*.corp.example' })
    expect(allowedHosts(config)).toEqual([])
  })
})

describe('isBasicAuthTargetAllowed', () => {
  describe('with ssh.basicAuthAllowedHosts set', () => {
    const config = makeConfig({
      host: LISTED_HOST,
      basicAuthAllowedHosts: ['host-a.example', `host-b.example:${ALT_PORT}`, `[${ULA}]:${ALT_PORT}`, TEST_IPS.UNIQUE_LOCAL_V6_ALT_UPPER],
      allowedSubnets: [TEST_SUBNETS.ANY]
    })

    it('allows a listed host on the default port only', () => {
      expect(isBasicAuthTargetAllowed(config, 'host-a.example', DEFAULT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, 'host-a.example', ALT_PORT)).toBe(false)
    })

    it('allows a host:port entry on that port only', () => {
      expect(isBasicAuthTargetAllowed(config, 'host-b.example', ALT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, 'host-b.example', DEFAULT_PORT)).toBe(false)
    })

    it('compares hosts case-insensitively', () => {
      expect(isBasicAuthTargetAllowed(config, 'HOST-A.Example', DEFAULT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, ULA_ALT, DEFAULT_PORT)).toBe(true)
    })

    it('matches IPv6 entries by address, with or without brackets on the target', () => {
      expect(isBasicAuthTargetAllowed(config, ULA, ALT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, `[${ULA}]`, ALT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, `[${ULA}]`, DEFAULT_PORT)).toBe(false)
      expect(isBasicAuthTargetAllowed(config, `[${ULA_ALT}]`, DEFAULT_PORT)).toBe(true)
    })

    it.each([
      ['[::1]', '::1', DEFAULT_PORT],
      ['[::1]', '[::1]', DEFAULT_PORT],
      ['[::1]:2222', '::1', ALT_PORT],
      ['[::1]:2222', '[::1]', ALT_PORT]
    ])('entry %s allows target %s on port %i', (entry, host, port) => {
      const v6Config = makeConfig({ basicAuthAllowedHosts: [entry] })
      expect(isBasicAuthTargetAllowed(v6Config, host, port)).toBe(true)
      expect(isBasicAuthTargetAllowed(v6Config, host, port === DEFAULT_PORT ? ALT_PORT : DEFAULT_PORT)).toBe(false)
    })

    it('needs an exact host: no suffix, prefix or trailing-dot match', () => {
      expect(isBasicAuthTargetAllowed(config, 'host-a.example.', DEFAULT_PORT)).toBe(false)
      expect(isBasicAuthTargetAllowed(config, 'x.host-a.example', DEFAULT_PORT)).toBe(false)
      expect(isBasicAuthTargetAllowed(config, 'host-a.example.attacker.example', DEFAULT_PORT)).toBe(false)
    })

    it('ignores ssh.host and allowedSubnets once the list is set', () => {
      expect(isBasicAuthTargetAllowed(config, LISTED_HOST, DEFAULT_PORT)).toBe(false)
      expect(isBasicAuthTargetAllowed(config, OTHER_HOST, DEFAULT_PORT)).toBe(false)
    })

    it('reads a bare host as the effective ssh.port', () => {
      const altConfig = makeConfig({ port: ALT_PORT, basicAuthAllowedHosts: ['host-a.example'] })
      expect(isBasicAuthTargetAllowed(altConfig, 'host-a.example', ALT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(altConfig, 'host-a.example', DEFAULT_PORT)).toBe(false)
    })
  })

  it('allows nothing when the list is set but every entry was invalid', () => {
    const config = makeConfig({
      host: LISTED_HOST,
      basicAuthAllowedHosts: [],
      allowedSubnets: [TEST_SUBNETS.ANY]
    })
    expect(isBasicAuthTargetAllowed(config, OTHER_HOST, DEFAULT_PORT)).toBe(false)
    expect(isBasicAuthTargetAllowed(config, LISTED_HOST, DEFAULT_PORT)).toBe(false)
  })

  describe('with the list unset', () => {
    it('allows only ssh.host/ssh.port when ssh.host is set', () => {
      const config = makeConfig({ host: LISTED_HOST, allowedSubnets: [TEST_SUBNETS.ANY] })
      expect(isBasicAuthTargetAllowed(config, LISTED_HOST, DEFAULT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, LISTED_HOST.toUpperCase(), DEFAULT_PORT)).toBe(true)
      expect(isBasicAuthTargetAllowed(config, LISTED_HOST, ALT_PORT)).toBe(false)
      expect(isBasicAuthTargetAllowed(config, OTHER_HOST, DEFAULT_PORT)).toBe(false)
    })

    it('allows any target when only ssh.allowedSubnets is set', () => {
      const config = makeConfig({ allowedSubnets: [TEST_SUBNETS.PRIVATE_10] })
      expect(isBasicAuthTargetAllowed(config, OTHER_HOST, ALT_PORT)).toBe(true)
    })

    it('allows no target when neither ssh.host nor allowedSubnets is set', () => {
      const config = makeConfig()
      expect(isBasicAuthTargetAllowed(config, OTHER_HOST, DEFAULT_PORT)).toBe(false)
      expect(isBasicAuthTargetAllowed(config, 'localhost', DEFAULT_PORT)).toBe(false)
    })
  })
})

describe('GET /ssh/host routes with Basic Auth', () => {
  it.each([
    [`/ssh/host/${OTHER_HOST}`],
    [`/ssh/host/${OTHER_HOST.toUpperCase()}`],
    [`/ssh/host/${LISTED_HOST}?port=${ALT_PORT}`],
    [`/ssh/host/${LISTED_HOST}.`],
    [`/ssh/host/${encodeURIComponent(OTHER_HOST)}`],
    [`/ssh/host/attacker%2Eexample`],
    [`/ssh/host/${OTHER_HOST}?host=${LISTED_HOST}`],
    [`/ssh/host/?port=${ALT_PORT}`]
  ])('%s: keeps no credentials and serves the login form', async (path) => {
    const session: TestSession = {}
    const config = makeConfig({ host: LISTED_HOST })
    const res = await request(makeApp(config, session)).get(path).auth(TEST_USERNAME, TEST_PASSWORD)

    expect(res.status).toBe(200)
    expect(session['sshCredentials']).toBeUndefined()
    expect(session['usedBasicAuth']).toBe(false)
    expect(res.text).not.toContain(TEST_PASSWORD)
    expect(res.text).not.toContain(TEST_USERNAME)
  })

  it('prefills the requested host and port for the login form', async () => {
    const session: TestSession = {}
    const res = await request(makeApp(makeConfig(), session))
      .get(`/ssh/host/${OTHER_HOST}?port=${ALT_PORT}`)
      .auth(TEST_USERNAME, TEST_PASSWORD)

    expect(res.status).toBe(200)
    expect(injectedConfig(res.text)).toMatchObject({
      autoConnect: false,
      connectionMode: 'host-locked',
      lockedHost: OTHER_HOST,
      lockedPort: ALT_PORT
    })
    expect(session['sshCredentials']).toBeUndefined()
  })

  it('lets only an allowed request set environment variables', async () => {
    const config = makeConfig({ host: LISTED_HOST })
    const allowed: TestSession = {}
    await request(makeApp(config, allowed))
      .get(`/ssh/host/${LISTED_HOST}?env=FOO:bar`)
      // A link on a gateway page: query env needs same-origin or user navigation
      .set('Sec-Fetch-Site', 'same-origin')
      .auth(TEST_USERNAME, TEST_PASSWORD)
    expect(allowed['envVars']).toEqual({ FOO: 'bar' })

    const refused: TestSession = {}
    await request(makeApp(config, refused))
      .get(`/ssh/host/${OTHER_HOST}?env=FOO:bar`)
      .set('Sec-Fetch-Site', 'same-origin')
      .auth(TEST_USERNAME, TEST_PASSWORD)
    expect(refused['envVars']).toBeUndefined()
  })

  it('keeps the credentials for a listed host:port', async () => {
    const session: TestSession = {}
    const config = makeConfig({ basicAuthAllowedHosts: [`${OTHER_HOST}:${ALT_PORT}`] })
    const res = await request(makeApp(config, session))
      .get(`/ssh/host/${OTHER_HOST}?port=${ALT_PORT}`)
      .auth(TEST_USERNAME, TEST_PASSWORD)

    expect(res.status).toBe(200)
    expect(session['usedBasicAuth']).toBe(true)
    expect(session['sshCredentials']).toMatchObject({
      username: TEST_USERNAME,
      host: OTHER_HOST,
      port: ALT_PORT
    })
  })

  it('keeps the credentials for any host when only allowedSubnets is set', async () => {
    const session: TestSession = {}
    const config = makeConfig({ allowedSubnets: [TEST_SUBNETS.PRIVATE_10] })
    await request(makeApp(config, session)).get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD)

    expect(session['sshCredentials']).toMatchObject({ host: OTHER_HOST })
  })

  it('does not change POST logins, which carry credentials the user typed', async () => {
    const session: TestSession = {}
    const res = await request(makeApp(makeConfig(), session))
      .post(`/ssh/host/${OTHER_HOST}`)
      .type('form')
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD })

    expect(res.status).toBe(200)
    expect(session['sshCredentials']).toMatchObject({ host: OTHER_HOST })
  })
})

// A session stored before the upgrade, or before the list changed
const storedSession = (host: string): TestSession => ({
  usedBasicAuth: true,
  sshCredentials: { username: TEST_USERNAME, password: TEST_PASSWORD, host, port: DEFAULT_PORT }
})

const checkInitialAuth = (config: Config, session: TestSession): { services: Services; context: AdapterContext } => {
  const services = createMockServices({ authSucceeds: true, sshConnectSucceeds: true }) as Services
  const req = { session }
  const context: AdapterContext = {
    socket: { id: 'socket-1', emit: vi.fn(), request: req } as unknown as AdapterContext['socket'],
    config,
    services,
    authPipeline: new UnifiedAuthPipeline(req as never, config),
    state: createAdapterSharedState(),
    protocol: 'ssh',
    debug: vi.fn(),
    logger: createStructuredLoggerStub()
  }
  new ServiceSocketAuthentication(context, {} as ServiceSocketPrompt).checkInitialAuth()
  return { services, context }
}

describe('socket auto-connect re-checks stored Basic Auth credentials', () => {
  it('asks for credentials instead of connecting to a target that is not allowed', async () => {
    const config = makeConfig({ basicAuthAllowedHosts: [LISTED_HOST] })
    const { services, context } = checkInitialAuth(config, storedSession(OTHER_HOST))
    await Promise.resolve()

    expect(services.ssh.connect).not.toHaveBeenCalled()
    expect(context.socket.emit).toHaveBeenCalledWith(SOCKET_EVENTS.AUTHENTICATION, { action: 'request_auth' })
  })

  it('still auto-connects to an allowed target', async () => {
    const config = makeConfig({ basicAuthAllowedHosts: [LISTED_HOST] })
    const { services } = checkInitialAuth(config, storedSession(LISTED_HOST))

    await vi.waitFor(() => {
      expect(services.ssh.connect).toHaveBeenCalledWith(expect.objectContaining({ host: LISTED_HOST }))
    })
  })
})
