// tests/unit/auth/auth-session.vitest.ts
// The auth session rules (app/auth/auth-session.ts): event sequences and the
// login a socket resolves from the state they leave.

import { describe, expect, it } from 'vitest'
import {
  EMPTY_AUTH_STATE,
  nextAuthState,
  resolveAuth,
  type AuthEvent,
  type AuthState
} from '../../../app/auth/auth-session.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import type { Config } from '../../../app/types/config.js'
import {
  parseCredentials,
  parseSshTarget,
  type Credentials,
  type SshTarget
} from '../../../app/validation/ssh-target.js'
import {
  TEST_PASSWORD,
  TEST_PASSWORD_ALT,
  TEST_PORTS,
  TEST_SSH,
  TEST_SSH_OTHER_HOST,
  TEST_SSH_PRIVATE_KEY_VALID,
  TEST_USERNAME
} from '../../test-constants.js'

const OTHER_HOST = TEST_SSH_OTHER_HOST
const ALT_PORT = TEST_PORTS.sshServerUnit

const makeConfig = (overrides: { host?: string | null; allowed?: string[] } = {}): Config => {
  const config = createDefaultConfig()
  config.ssh.host = overrides.host === undefined ? TEST_SSH.HOST : overrides.host
  config.ssh.port = TEST_SSH.PORT
  // Unset: Basic Auth may go to ssh.host only
  if (overrides.allowed !== undefined) {
    config.ssh.basicAuthAllowedHosts = overrides.allowed
  }
  return config
}

const config = makeConfig()

const credentials = (raw: Record<string, unknown> = {}): Credentials => {
  const parsed = parseCredentials({ username: TEST_USERNAME, password: TEST_PASSWORD, ...raw })
  if (!parsed.ok) {
    throw parsed.error
  }
  return parsed.value
}

const target = (host: string = TEST_SSH.HOST, port: number = TEST_SSH.PORT): SshTarget => {
  const parsed = parseSshTarget({ host, port }, config)
  if (!parsed.ok) {
    throw parsed.error
  }
  return parsed.value
}

const basic = (overrides: Partial<Extract<AuthEvent, { type: 'basicAuthReceived' }>> = {}): AuthEvent => ({
  type: 'basicAuthReceived',
  credentials: credentials(),
  source: 'client',
  target: target(),
  ...overrides
})

const posted = (overrides: Partial<Extract<AuthEvent, { type: 'credentialsPosted' }>> = {}): AuthEvent => ({
  type: 'credentialsPosted',
  credentials: credentials(),
  source: 'client',
  target: target(),
  ...overrides
})

const run = (events: readonly AuthEvent[], from: AuthState = EMPTY_AUTH_STATE): AuthState =>
  events.reduce((state, event) => nextAuthState(state, event), from)

/** The state summarised for the table: method, target host and failure */
const summary = (state: AuthState): string => {
  if (state.login === null) {
    return state.failed ? 'none, failed' : 'none'
  }
  const host = state.login.target?.host ?? 'no target'
  return `${state.login.method} ${state.login.source} @ ${host}${state.failed ? ', failed' : ''}`
}

describe('nextAuthState', () => {
  const SEQUENCES: ReadonlyArray<[string, readonly AuthEvent[], string]> = [
    ['nothing happened', [], 'none'],
    ['Basic Auth arrives', [basic()], `basicAuth client @ ${TEST_SSH.HOST}`],
    ['config credentials arrive', [basic({ source: 'config' })], `basicAuth config @ ${TEST_SSH.HOST}`],
    ['Basic Auth arrives with no ssh.host', [basic({ target: null })], 'basicAuth client @ no target'],
    ['the GET route names the target', [basic({ target: null }), { type: 'targetChosen', target: target(OTHER_HOST) }], `basicAuth client @ ${OTHER_HOST}`],
    ['a target with no login stored', [{ type: 'targetChosen', target: target() }], 'none'],
    ['a POST login', [posted()], `post client @ ${TEST_SSH.HOST}`],
    ['the login fails', [basic(), { type: 'authFailed' }], 'none, failed'],
    ['a cached Basic header after a failure clears the failure only', [basic(), { type: 'authFailed' }, basic()], 'none'],
    ['the next Basic header stores again', [basic(), { type: 'authFailed' }, basic(), basic()], `basicAuth client @ ${TEST_SSH.HOST}`],
    ['a POST after a failure keeps the failure', [{ type: 'authFailed' }, posted()], `post client @ ${TEST_SSH.HOST}, failed`],
    ['a manual login after a failure clears it', [{ type: 'authFailed' }, { type: 'authSucceeded' }], 'none'],
    ['a success keeps the stored login', [posted(), { type: 'authSucceeded' }], `post client @ ${TEST_SSH.HOST}`],
    ['/force-reconnect drops the login', [posted(), { type: 'cleared' }], 'none'],
    ['/force-reconnect keeps a failure', [{ type: 'authFailed' }, { type: 'cleared' }], 'none, failed'],
    ['/reauth starts over', [posted(), { type: 'authFailed' }, { type: 'reauthRequested' }], 'none'],
    ['/reauth then Basic Auth stores again', [{ type: 'authFailed' }, { type: 'reauthRequested' }, basic()], `basicAuth client @ ${TEST_SSH.HOST}`],
    ['a POST replaces a Basic login', [basic(), posted({ target: target(OTHER_HOST) })], `post client @ ${OTHER_HOST}`]
  ]

  it.each(SEQUENCES)('%s', (_label, events, expected) => {
    expect(summary(run(events))).toBe(expected)
  })

  it('keeps the credentials it was given', () => {
    const key = credentials({ password: undefined, privateKey: TEST_SSH_PRIVATE_KEY_VALID })
    expect(run([posted({ credentials: key })]).login?.credentials).toBe(key)
  })

  it('never changes the state it is given', () => {
    const state = run([posted()])
    const before = structuredClone(state)
    nextAuthState(state, { type: 'targetChosen', target: target(OTHER_HOST) })
    nextAuthState(state, { type: 'authFailed' })
    expect(state).toEqual(before)
  })
})

describe('resolveAuth', () => {
  const RESOLUTIONS: ReadonlyArray<[string, AuthState, Config, string]> = [
    ['no login: ask', EMPTY_AUTH_STATE, config, 'manual noLogin'],
    ['a failure: ask, even with a login', { ...run([posted()]), failed: true }, config, 'manual failed'],
    ['a Basic Auth login to ssh.host', run([basic()]), config, 'basicAuth client'],
    ['a POST login', run([posted({ target: target(OTHER_HOST) })]), config, 'post client'],
    ['config credentials to ssh.host', run([basic({ source: 'config' })]), config, 'basicAuth config'],
    ['config credentials elsewhere (#586)', run([basic({ source: 'config', target: target(OTHER_HOST) })]), config, 'manual configTargetNotPinned'],
    ['config credentials on another port (#586)', run([posted({ source: 'config', target: target(TEST_SSH.HOST, ALT_PORT) })]), config, 'manual configTargetNotPinned'],
    ['config credentials with no target', run([basic({ source: 'config', target: null })]), config, 'manual configTargetNotPinned'],
    ['Basic Auth to a target not allowed', run([basic({ target: target(OTHER_HOST) })]), config, 'manual basicAuthTargetNotAllowed'],
    ['Basic Auth to a listed target', run([basic({ target: target(OTHER_HOST) })]), makeConfig({ allowed: [OTHER_HOST] }), 'basicAuth client'],
    ['Basic Auth with no target yet', run([basic({ target: null })]), config, 'manual unusableLogin'],
    ['a login with no password or key', run([posted({ credentials: credentials({ password: undefined }) })]), config, 'manual unusableLogin']
  ]

  it.each(RESOLUTIONS)('%s', (_label, state, cfg, expected) => {
    const resolution = resolveAuth(state, cfg)
    const actual = resolution.method === 'manual'
      ? `manual ${resolution.reason}`
      : `${resolution.method} ${resolution.source}`
    expect(actual).toBe(expected)
  })

  it('returns the stored login to connect with', () => {
    const resolution = resolveAuth(run([posted({ target: target(OTHER_HOST, ALT_PORT) })]), config)
    expect(resolution).toMatchObject({
      method: 'post',
      login: {
        target: { host: OTHER_HOST, port: ALT_PORT },
        credentials: { username: TEST_USERNAME, password: TEST_PASSWORD }
      }
    })
  })

  it.each([
    ['basicAuth', run([basic()])],
    ['post', run([posted()])],
    ['config', run([basic({ source: 'config' })])]
  ] as const)('withholds %s credentials from telnet', (withheld, state) => {
    expect(resolveAuth(state, config, 'telnet')).toEqual({
      method: 'manual',
      reason: 'telnet',
      withheld
    })
  })

  it('withholds nothing from telnet when nothing is stored', () => {
    expect(resolveAuth(EMPTY_AUTH_STATE, config, 'telnet')).toMatchObject({ withheld: null })
  })

  it('uses the credentials of the last login, not an earlier one', () => {
    const state = run([basic(), { type: 'authFailed' }, basic(), posted({ credentials: credentials({ password: TEST_PASSWORD_ALT }) })])
    const resolution = resolveAuth(state, config)
    expect(resolution.method === 'post' && resolution.login.credentials.password).toBe(TEST_PASSWORD_ALT)
  })
})
