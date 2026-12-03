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

/** One table row: name, input, expected type, then message and host when they need saying */
type Row = readonly [
  name: string,
  input: unknown,
  type: SshErrorType,
  message?: string,
  host?: string,
]

/** The input's own message: the expected message unless a row names another */
const ownMessage = (input: unknown): string => {
  if (typeof input === 'string') {
    return input
  }
  if (input instanceof Error) {
    return input.message
  }
  const fields = input as { message?: string }
  return fields.message ?? ''
}

const toCase = (group: string, [name, input, type, message, host]: Row): Case => {
  const base = { name: `${group}: ${name}`, input, type, message: message ?? ownMessage(input) }
  return host === undefined ? base : { ...base, host }
}

const LONG_HOST = 'a'.repeat(300)
const HOST = TEST_SSH.HOST
const NO_HOST = INVALID_TEST_VALUES.NON_EXISTENT_HOST
const REFUSED = `connect ECONNREFUSED ${TEST_SSH.IP_ADDRESS}:${TEST_SSH.PORT}`
const TIMED_OUT = `connect ETIMEDOUT ${TEST_SOCKET_CONSTANTS.TARGET_HOST}:${TEST_SSH.PORT}`
const UNKNOWN = 'Unknown SSH error'

/** ssh2 and net errors as the socket adapter receives them */
const LIVE: readonly Row[] = [
  [
    'all auth methods failed',
    withFields('All configured authentication methods failed', { level: 'client-authentication' }),
    'auth',
  ],
  ['permission denied', new Error('Permission denied (publickey,password)'), 'auth'],
  ['password', new Error('Bad password'), 'auth'],
  ['no matching', new Error('Handshake failed: no matching key exchange algorithm'), 'algorithm'],
  [
    'handshake timeout is timeout',
    withFields('Timed out while waiting for handshake', { level: 'client-timeout' }),
    'timeout',
  ],
  ['ready timeout', new Error('Connection timeout'), 'timeout'],
  ['timed out', new Error('Operation timed out'), 'timeout'],
  ['refused', withFields(REFUSED, { code: 'ECONNREFUSED' }), 'network'],
  ['refused, empty message', withFields('', { code: 'ECONNREFUSED' }), 'network', 'ECONNREFUSED'],
  [
    'ENOTFOUND is dns',
    withFields(`getaddrinfo ENOTFOUND ${HOST}`, { code: 'ENOTFOUND', hostname: HOST }),
    'dns',
    undefined,
    HOST,
  ],
  ['connect ETIMEDOUT is timeout', withFields(TIMED_OUT, { code: 'ETIMEDOUT' }), 'timeout'],
  ['unreachable', new Error('Network unreachable'), 'network'],
  ['connection lost', new Error('Connection lost'), 'network'],
  [
    'AggregateError stack',
    Object.assign(new Error(''), { stack: 'AggregateError [ECONNREFUSED]: connect' }),
    'network',
    'ECONNREFUSED',
  ],
  [
    'empty error',
    Object.assign(new Error(''), { stack: undefined }),
    'network',
    'Connection failed',
  ],
  ['unexpected', new Error('Something unexpected happened'), 'unknown'],
  ['non-error', null, 'unknown', UNKNOWN],
]

/** `unknown` on the live path, now specific */
const REFINED: readonly Row[] = [
  [
    'EAI_AGAIN is dns',
    withFields(`getaddrinfo EAI_AGAIN ${NO_HOST}`, { code: 'EAI_AGAIN', hostname: NO_HOST }),
    'dns',
    undefined,
    NO_HOST,
  ],
  [
    'EAI_NONAME from message',
    new Error(`getaddrinfo EAI_NONAME ${NO_HOST}`),
    'dns',
    undefined,
    NO_HOST,
  ],
  ['bare ETIMEDOUT is timeout', withFields('', { code: 'ETIMEDOUT' }), 'timeout', 'ETIMEDOUT'],
  ['ECONNRESET is network', withFields('read ECONNRESET', { code: 'ECONNRESET' }), 'network'],
  ['EHOSTUNREACH is network', withFields('', { code: 'EHOSTUNREACH' }), 'network', 'EHOSTUNREACH'],
  ['auth level', withFields('Rejected', { level: 'client-authentication' }), 'auth'],
  ['timeout level', withFields('Gave up', { level: 'client-timeout' }), 'timeout'],
  [
    'timeout level before a dns code',
    withFields('Gave up', { level: 'client-timeout', code: 'EAI_AGAIN' }),
    'timeout',
  ],
]

/** #655's ssh-validator analyzeConnectionError and enhanceErrorMessage (host part) */
const SAVED_VALIDATOR: readonly Row[] = [
  [
    'ENOTFOUND code',
    { code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND ${HOST}` },
    'dns',
    undefined,
    HOST,
  ],
  [
    'ENOTFOUND message only',
    { message: `getaddrinfo ENOTFOUND ${NO_HOST}` },
    'dns',
    undefined,
    NO_HOST,
  ],
  ['ECONNREFUSED', { code: 'ECONNREFUSED', message: REFUSED }, 'network'],
  [
    'connect ETIMEDOUT',
    { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT' },
    'timeout',
  ],
  [
    'auth level',
    { level: 'client-authentication', message: 'All configured authentication methods failed' },
    'auth',
  ],
  ['auth message', { message: 'Authentication failed' }, 'auth'],
  ['unexpected', { message: 'Something unexpected happened' }, 'unknown'],
  [
    'script in host is stripped',
    { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND host<script>alert(1)</script>' },
    'dns',
    undefined,
    'hostscriptalert1script',
  ],
  ['no host in message', { code: 'ENOTFOUND', message: 'getaddrinfo' }, 'dns'],
  [
    'host without a code word',
    { code: 'ENOTFOUND', message: 'getaddrinfo server.local' },
    'dns',
    undefined,
    'server.local',
  ],
  [
    'no code field',
    { message: 'getaddrinfo ENOTFOUND database-host' },
    'dns',
    undefined,
    'database-host',
  ],
  [
    'host capped at 253',
    { code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND ${LONG_HOST}` },
    'dns',
    undefined,
    'a'.repeat(253),
  ],
  ['ECONNREFUSED unchanged', { code: 'ECONNREFUSED', message: 'Connection refused' }, 'network'],
  ['ETIMEDOUT unchanged', { code: 'ETIMEDOUT', message: 'Operation timed out' }, 'timeout'],
  ['auth unchanged', { message: 'Authentication failed' }, 'auth'],
]

/** #655's error-handler categorizeError and extractErrorMessage */
const SAVED_HANDLER: readonly Row[] = [
  ['permission denied', { message: 'Permission denied' }, 'auth'],
  ['auth level only', { level: 'client-authentication' }, 'auth', UNKNOWN],
  ['AUTH_FAILED code', { code: 'AUTH_FAILED' }, 'auth', 'AUTH_FAILED'],
  ['ECONNREFUSED code', { code: 'ECONNREFUSED' }, 'network', 'ECONNREFUSED'],
  ['ENOTFOUND code', { code: 'ENOTFOUND' }, 'dns', 'ENOTFOUND'],
  ['connection refused', { message: 'Connection refused' }, 'network'],
  ['network unreachable', { message: 'Network unreachable' }, 'network'],
  ['ETIMEDOUT code', { code: 'ETIMEDOUT' }, 'timeout', 'ETIMEDOUT'],
  ['operation timed out', { message: 'Operation timed out' }, 'timeout'],
  ['request timeout', { message: 'Request timeout' }, 'timeout'],
  ['SSH connection failed', { message: 'SSH connection failed' }, 'network'],
  ['went wrong', { message: 'Something went wrong' }, 'unknown'],
  ['Error', new Error('Connection failed'), 'network'],
  ['string', 'Simple error', 'unknown'],
  ['string timeout', 'Connection timeout', 'timeout'],
  ['object with code', { message: 'Auth failed', code: 'AUTH_ERR' }, 'auth'],
  ['null', null, 'unknown', UNKNOWN],
  ['undefined', undefined, 'unknown', UNKNOWN],
  ['empty object', {}, 'unknown', UNKNOWN],
  ['unrelated object', { foo: 'bar' }, 'unknown', UNKNOWN],
]

const CASES: readonly Case[] = [
  ...LIVE.map((row) => toCase('live', row)),
  ...REFINED.map((row) => toCase('refined', row)),
  ...SAVED_VALIDATOR.map((row) => toCase('#655 validator', row)),
  ...SAVED_HANDLER.map((row) => toCase('#655 error-handler', row)),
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
 * classifySshError's rules before #665, kept as an oracle: the message rules
 * first (the socket adapter's old classifier), then ssh2's structured fields
 * for what they left `unknown`.
 */
const oldMessageType = (message: string): SshErrorType => {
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

const field = (input: unknown, key: string): string | undefined => {
  if (typeof input !== 'object' || input === null) {
    return undefined
  }
  const value: unknown = Reflect.get(input, key)
  return typeof value === 'string' && value !== '' ? value : undefined
}

const OLD_DNS = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_NONAME', 'EAI_FAIL', 'EAI_NODATA'])
const OLD_NETWORK = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'EPIPE',
])

const oldFieldType = (input: unknown, message: string): SshErrorType => {
  const code = field(input, 'code') ?? ''
  const level = field(input, 'level')
  const fromMessage = /getaddrinfo (E[A-Z_]+)/.exec(message)?.[1]
  if (level === 'client-authentication') {
    return 'auth'
  }
  if (OLD_DNS.has(code) || OLD_DNS.has(fromMessage ?? '')) {
    return 'dns'
  }
  if (code === 'ETIMEDOUT' || level === 'client-timeout') {
    return 'timeout'
  }
  return OLD_NETWORK.has(code) ? 'network' : 'unknown'
}

const oldType = (input: unknown, message: string): SshErrorType => {
  const byMessage = oldMessageType(message)
  return byMessage === 'unknown' ? oldFieldType(input, message) : byMessage
}

/**
 * Every row whose type moved when the structured fields began to be checked
 * first (#665), as [old type, new type]. Title follows the type; the modal's
 * retry button shows for `auth` and `timeout`.
 */
const CHANGED = new Map<string, readonly [SshErrorType, SshErrorType]>([
  ['live: handshake timeout is timeout', ['algorithm', 'timeout']],
  ['live: ENOTFOUND is dns', ['network', 'dns']],
  ['live: connect ETIMEDOUT is timeout', ['network', 'timeout']],
  ['#655 validator: ENOTFOUND code', ['network', 'dns']],
  ['#655 validator: ENOTFOUND message only', ['network', 'dns']],
  ['#655 validator: connect ETIMEDOUT', ['network', 'timeout']],
  ['#655 validator: script in host is stripped', ['network', 'dns']],
  ['#655 validator: no code field', ['network', 'dns']],
  ['#655 validator: host capped at 253', ['network', 'dns']],
  ['#655 error-handler: ENOTFOUND code', ['network', 'dns']],
  ['refined: timeout level before a dns code', ['dns', 'timeout']],
])

describe('classifySshError against its old rule order', () => {
  it('lists only rows that exist', () => {
    const names = new Set(CASES.map((c) => c.name))
    expect([...CHANGED.keys()].filter((name) => !names.has(name))).toEqual([])
  })

  it.each(CASES)('$name', ({ name, input }) => {
    const result = classifySshError(input)
    const old = oldType(input, result.message)
    const change = CHANGED.get(name)
    expect([old, result.type]).toEqual(change ?? [old, old])
    if (input instanceof Error) {
      expect(result.message).toBe(normalizeSSHErrorMessage(input))
    }
  })
})
