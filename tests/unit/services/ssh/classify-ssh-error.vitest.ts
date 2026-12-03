/* eslint-disable unicorn/error-message -- empty messages are one of the shapes ssh2 emits */
import { describe, it, expect } from 'vitest'
import {
  classifySshError,
  type SshErrorType,
} from '../../../../app/services/ssh/classify-ssh-error.js'
import { TEST_SSH, TEST_SOCKET_CONSTANTS, INVALID_TEST_VALUES } from '../../../test-constants.js'
import { normalizeSSHErrorMessage } from '../../../../app/services/ssh/error-normalizer.js'

const TITLE = new Map<SshErrorType, string>([
  ['auth', 'Authentication Failed'],
  ['algorithm', 'Algorithm Mismatch'],
  ['timeout', 'Connection Timeout'],
  ['network', 'Connection Failed'],
  ['dns', 'Host Not Found'],
  ['unknown', 'SSH Connection Error'],
])

const withFields = (message: string, fields: Record<string, string>): Error =>
  Object.assign(new Error(message), fields)

interface Case {
  readonly name: string
  readonly input: unknown
  readonly type: SshErrorType
  readonly message: string
  readonly host?: string
}

const LONG_HOST = 'a'.repeat(300)
const HOST = TEST_SSH.HOST
const NO_HOST = INVALID_TEST_VALUES.NON_EXISTENT_HOST
const REFUSED = `connect ECONNREFUSED ${TEST_SSH.IP_ADDRESS}:${TEST_SSH.PORT}`
const TIMED_OUT = `connect ETIMEDOUT ${TEST_SOCKET_CONSTANTS.TARGET_HOST}:${TEST_SSH.PORT}`

/**
 * Rows marked "live" are what the modal showed before this classifier existed
 * and must not change. Rows marked "#655" come from the classifiers removed
 * in #655 (ssh-validator analyzeConnectionError, error-handler categorizeError
 * and extractErrorMessage). "refined" rows were `unknown` on the live path.
 */
const CASES: readonly Case[] = [
  // live: ssh2 / net errors as the socket adapter receives them
  {
    name: 'live: all auth methods failed',
    input: withFields('All configured authentication methods failed', {
      level: 'client-authentication',
    }),
    type: 'auth',
    message: 'All configured authentication methods failed',
  },
  {
    name: 'live: permission denied',
    input: new Error('Permission denied (publickey,password)'),
    type: 'auth',
    message: 'Permission denied (publickey,password)',
  },
  {
    name: 'live: password',
    input: new Error('Bad password'),
    type: 'auth',
    message: 'Bad password',
  },
  {
    name: 'live: no matching algorithm',
    input: new Error('Handshake failed: no matching key exchange algorithm'),
    type: 'algorithm',
    message: 'Handshake failed: no matching key exchange algorithm',
  },
  {
    name: 'live: handshake timeout stays algorithm',
    input: withFields('Timed out while waiting for handshake', { level: 'client-timeout' }),
    type: 'algorithm',
    message: 'Timed out while waiting for handshake',
  },
  {
    name: 'live: ready timeout',
    input: new Error('Connection timeout'),
    type: 'timeout',
    message: 'Connection timeout',
  },
  {
    name: 'live: timed out',
    input: new Error('Operation timed out'),
    type: 'timeout',
    message: 'Operation timed out',
  },
  {
    name: 'live: refused',
    input: withFields(REFUSED, { code: 'ECONNREFUSED' }),
    type: 'network',
    message: REFUSED,
  },
  {
    name: 'live: refused, empty message',
    input: withFields('', { code: 'ECONNREFUSED' }),
    type: 'network',
    message: 'ECONNREFUSED',
  },
  {
    name: 'live: ENOTFOUND stays network',
    input: withFields(`getaddrinfo ENOTFOUND ${HOST}`, { code: 'ENOTFOUND', hostname: HOST }),
    type: 'network',
    message: `getaddrinfo ENOTFOUND ${HOST}`,
    host: HOST,
  },
  {
    name: 'live: ETIMEDOUT with "connect" stays network',
    input: withFields(TIMED_OUT, { code: 'ETIMEDOUT' }),
    type: 'network',
    message: TIMED_OUT,
  },
  {
    name: 'live: unreachable',
    input: new Error('Network unreachable'),
    type: 'network',
    message: 'Network unreachable',
  },
  {
    name: 'live: connection lost',
    input: new Error('Connection lost'),
    type: 'network',
    message: 'Connection lost',
  },
  {
    name: 'live: AggregateError stack',
    input: Object.assign(new Error(''), { stack: 'AggregateError [ECONNREFUSED]: connect' }),
    type: 'network',
    message: 'ECONNREFUSED',
  },
  {
    name: 'live: empty error',
    input: Object.assign(new Error(''), { stack: undefined }),
    type: 'network',
    message: 'Connection failed',
  },
  {
    name: 'live: unexpected',
    input: new Error('Something unexpected happened'),
    type: 'unknown',
    message: 'Something unexpected happened',
  },
  { name: 'live: non-error', input: null, type: 'unknown', message: 'Unknown SSH error' },

  // refined: `unknown` on the live path, now specific
  {
    name: 'refined: EAI_AGAIN is dns',
    input: withFields(`getaddrinfo EAI_AGAIN ${NO_HOST}`, { code: 'EAI_AGAIN', hostname: NO_HOST }),
    type: 'dns',
    message: `getaddrinfo EAI_AGAIN ${NO_HOST}`,
    host: NO_HOST,
  },
  {
    name: 'refined: EAI_NONAME from message',
    input: new Error(`getaddrinfo EAI_NONAME ${NO_HOST}`),
    type: 'dns',
    message: `getaddrinfo EAI_NONAME ${NO_HOST}`,
    host: NO_HOST,
  },
  {
    name: 'refined: bare ETIMEDOUT is timeout',
    input: withFields('', { code: 'ETIMEDOUT' }),
    type: 'timeout',
    message: 'ETIMEDOUT',
  },
  {
    name: 'refined: ECONNRESET is network',
    input: withFields('read ECONNRESET', { code: 'ECONNRESET' }),
    type: 'network',
    message: 'read ECONNRESET',
  },
  {
    name: 'refined: EHOSTUNREACH is network',
    input: withFields('', { code: 'EHOSTUNREACH' }),
    type: 'network',
    message: 'EHOSTUNREACH',
  },
  {
    name: 'refined: client-authentication level is auth',
    input: withFields('Rejected', { level: 'client-authentication' }),
    type: 'auth',
    message: 'Rejected',
  },
  {
    name: 'refined: client-timeout level is timeout',
    input: withFields('Gave up', { level: 'client-timeout' }),
    type: 'timeout',
    message: 'Gave up',
  },

  // #655: analyzeConnectionError
  {
    name: '#655 analyze: ENOTFOUND code',
    input: { code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND ${HOST}` },
    type: 'network',
    message: `getaddrinfo ENOTFOUND ${HOST}`,
    host: HOST,
  },
  {
    name: '#655 analyze: ENOTFOUND message only',
    input: { message: `getaddrinfo ENOTFOUND ${NO_HOST}` },
    type: 'network',
    message: `getaddrinfo ENOTFOUND ${NO_HOST}`,
    host: NO_HOST,
  },
  {
    name: '#655 analyze: ECONNREFUSED',
    input: { code: 'ECONNREFUSED', message: REFUSED },
    type: 'network',
    message: REFUSED,
  },
  {
    name: '#655 analyze: auth level',
    input: {
      level: 'client-authentication',
      message: 'All configured authentication methods failed',
    },
    type: 'auth',
    message: 'All configured authentication methods failed',
  },
  {
    name: '#655 analyze: auth message',
    input: { message: 'Authentication failed' },
    type: 'auth',
    message: 'Authentication failed',
  },
  {
    name: '#655 analyze: unexpected',
    input: { message: 'Something unexpected happened' },
    type: 'unknown',
    message: 'Something unexpected happened',
  },

  // #655: enhanceErrorMessage (host extraction; message text is left alone)
  {
    name: '#655 enhance: script in host is stripped',
    input: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND host<script>alert(1)</script>' },
    type: 'network',
    message: 'getaddrinfo ENOTFOUND host<script>alert(1)</script>',
    host: 'hostscriptalert1script',
  },
  {
    name: '#655 enhance: no host in message',
    input: { code: 'ENOTFOUND', message: 'getaddrinfo' },
    type: 'dns',
    message: 'getaddrinfo',
  },
  {
    name: '#655 enhance: host capped at 253',
    input: { code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND ${LONG_HOST}` },
    type: 'network',
    message: `getaddrinfo ENOTFOUND ${LONG_HOST}`,
    host: 'a'.repeat(253),
  },

  {
    name: '#655 analyze: connect ETIMEDOUT keeps the live rule (network)',
    input: { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' },
    type: 'network',
    message: 'connect ETIMEDOUT',
  },
  {
    name: '#655 enhance: host without a code word',
    input: { code: 'ENOTFOUND', message: 'getaddrinfo server.local' },
    type: 'dns',
    message: 'getaddrinfo server.local',
    host: 'server.local',
  },
  {
    name: '#655 enhance: no code field',
    input: { message: 'getaddrinfo ENOTFOUND database-host' },
    type: 'network',
    message: 'getaddrinfo ENOTFOUND database-host',
    host: 'database-host',
  },
  {
    name: '#655 enhance: ECONNREFUSED unchanged',
    input: { code: 'ECONNREFUSED', message: 'Connection refused' },
    type: 'network',
    message: 'Connection refused',
  },
  {
    name: '#655 enhance: ETIMEDOUT unchanged',
    input: { code: 'ETIMEDOUT', message: 'Operation timed out' },
    type: 'timeout',
    message: 'Operation timed out',
  },
  {
    name: '#655 enhance: auth unchanged',
    input: { message: 'Authentication failed' },
    type: 'auth',
    message: 'Authentication failed',
  },

  // #655: categorizeError and extractErrorMessage
  {
    name: '#655 categorize: permission denied',
    input: { message: 'Permission denied' },
    type: 'auth',
    message: 'Permission denied',
  },
  {
    name: '#655 categorize: auth level only',
    input: { level: 'client-authentication' },
    type: 'auth',
    message: 'Unknown SSH error',
  },
  {
    name: '#655 categorize: AUTH_FAILED code',
    input: { code: 'AUTH_FAILED' },
    type: 'auth',
    message: 'AUTH_FAILED',
  },
  {
    name: '#655 categorize: ECONNREFUSED code',
    input: { code: 'ECONNREFUSED' },
    type: 'network',
    message: 'ECONNREFUSED',
  },
  {
    name: '#655 categorize: ENOTFOUND code',
    input: { code: 'ENOTFOUND' },
    type: 'network',
    message: 'ENOTFOUND',
  },
  {
    name: '#655 categorize: connection refused',
    input: { message: 'Connection refused' },
    type: 'network',
    message: 'Connection refused',
  },
  {
    name: '#655 categorize: ETIMEDOUT code',
    input: { code: 'ETIMEDOUT' },
    type: 'timeout',
    message: 'ETIMEDOUT',
  },
  {
    name: '#655 categorize: request timeout',
    input: { message: 'Request timeout' },
    type: 'timeout',
    message: 'Request timeout',
  },
  {
    name: '#655 categorize: SSH connection failed',
    input: { message: 'SSH connection failed' },
    type: 'network',
    message: 'SSH connection failed',
  },
  {
    name: '#655 categorize: went wrong',
    input: { message: 'Something went wrong' },
    type: 'unknown',
    message: 'Something went wrong',
  },
  {
    name: '#655 categorize: network unreachable',
    input: { message: 'Network unreachable' },
    type: 'network',
    message: 'Network unreachable',
  },
  {
    name: '#655 categorize: operation timed out',
    input: { message: 'Operation timed out' },
    type: 'timeout',
    message: 'Operation timed out',
  },
  { name: '#655 categorize: null', input: null, type: 'unknown', message: 'Unknown SSH error' },
  {
    name: '#655 extract: Error',
    input: new Error('Connection failed'),
    type: 'network',
    message: 'Connection failed',
  },
  { name: '#655 extract: string', input: 'Simple error', type: 'unknown', message: 'Simple error' },
  {
    name: '#655 extract: string timeout',
    input: 'Connection timeout',
    type: 'timeout',
    message: 'Connection timeout',
  },
  {
    name: '#655 extract: object with code',
    input: { message: 'Auth failed', code: 'AUTH_ERR' },
    type: 'auth',
    message: 'Auth failed',
  },
  {
    name: '#655 extract: undefined',
    input: undefined,
    type: 'unknown',
    message: 'Unknown SSH error',
  },
  { name: '#655 extract: empty object', input: {}, type: 'unknown', message: 'Unknown SSH error' },
  {
    name: '#655 extract: unrelated object',
    input: { foo: 'bar' },
    type: 'unknown',
    message: 'Unknown SSH error',
  },
]

describe('classifySshError', () => {
  it.each(CASES)('$name', ({ input, type, message, host }) => {
    const expected =
      host === undefined
        ? { type, message, title: TITLE.get(type) }
        : { type, message, title: TITLE.get(type), host }
    expect(classifySshError(input)).toEqual(expected)
  })

  it('does not throw on hostile inputs', () => {
    const throwingGetter = Object.defineProperty({}, 'message', {
      get: () => {
        throw new Error('boom')
      },
      enumerable: true,
    })
    for (const input of [0, 42n, Symbol('s'), () => undefined, [], Object.create(null) as object]) {
      expect(classifySshError(input).type).toBe('unknown')
    }
    expect(() => classifySshError(throwingGetter)).not.toThrow()
  })
})

/**
 * The socket adapter's classifier before classifySshError, kept here as an
 * oracle: on every Error input (the only shape the adapter receives), the new
 * type must equal the old one wherever the old one was more than `unknown`.
 */
const legacyType = (message: string): SshErrorType => {
  const m = message.toLowerCase()
  const has = (...needles: string[]): boolean => needles.some((n) => m.includes(n))
  if (has('authentication', 'auth', 'password', 'permission denied')) {
    return 'auth'
  }
  if (has('algorithm', 'handshake', 'no matching')) {
    return 'algorithm'
  }
  if (has('timeout', 'timed out')) {
    return 'timeout'
  }
  if (has('econnrefused', 'enotfound', 'connect', 'network', 'unreachable')) {
    return 'network'
  }
  return 'unknown'
}

describe('classifySshError against the old socket adapter rules', () => {
  const errorCases = CASES.filter((c) => c.input instanceof Error)

  it.each(errorCases)('$name', ({ input }) => {
    const result = classifySshError(input)
    const old = legacyType(normalizeSSHErrorMessage(input))
    expect(result.message).toBe(normalizeSSHErrorMessage(input))
    if (old !== 'unknown') {
      expect(result.type).toBe(old)
    }
  })
})
