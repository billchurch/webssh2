// tests/unit/validation/ssh-target.vitest.ts
// Table-driven tests for the entry-point parsers: one rule per field

import { describe, it, expect, vi } from 'vitest'
import {
  parseSshTarget,
  parseCredentials,
  ValidationError,
  type RawSshTarget,
  type SshTarget,
  type SshTargetDefaults
} from '../../../app/validation/ssh-target.js'
import type { Result } from '../../../app/types/result.js'
import { VALIDATION_LIMITS } from '../../../app/constants/validation.js'
import {
  TEST_SSH,
  TEST_USERNAME,
  TEST_PASSWORD,
  TEST_PRIVATE_KEY,
  TEST_PASSPHRASE,
  TEST_PORTS
} from '../../test-constants.js'

const CONFIG_PORT = TEST_PORTS.sshServerUnit
const CONFIG_TERM = 'xterm-256color'
const cfg: SshTargetDefaults = { ssh: { port: CONFIG_PORT, term: CONFIG_TERM } }

const target = (raw: RawSshTarget): Result<SshTarget, ValidationError> =>
  parseSshTarget({ host: TEST_SSH.HOST, ...raw }, cfg)

const expectFailure = (
  result: { ok: boolean; error?: unknown },
  field: ValidationError['field'],
  message: string
): void => {
  expect(result.ok).toBe(false)
  expect(result.error).toBeInstanceOf(ValidationError)
  const error = result.error as ValidationError
  expect(error.field).toBe(field)
  expect(error.message).toBe(message)
}

describe('parseSshTarget', () => {
  describe('port', () => {
    it.each([
      ['a number', TEST_SSH.PORT, TEST_SSH.PORT],
      ['a digit string', '22', 22],
      ['the lowest port', 1, 1],
      ['the highest port', '65535', 65535],
      ['leading zeros', '0022', 22],
      ['an integral float', 22.0, 22],
      ['missing', undefined, CONFIG_PORT],
      ['null', null, CONFIG_PORT],
      ['empty', '', CONFIG_PORT]
    ])('accepts %s', (_label, port, expected) => {
      const result = target({ port })
      expect(result.ok && result.value.port).toBe(expected)
    })

    it.each([
      ['a trailing suffix', '22abc'],
      ['a decimal string', '22.5'],
      ['a decimal number', 22.5],
      ['zero', 0],
      ['zero as a string', '0'],
      ['too high', TEST_SSH.INVALID_VALUES.PORT_TOO_HIGH],
      ['too high as a string', '70000'],
      ['negative', TEST_SSH.INVALID_VALUES.PORT_NEGATIVE],
      ['a signed string', '+22'],
      ['padded', ' 22'],
      ['a word', TEST_SSH.INVALID_VALUES.STRING_PORT],
      ['hexadecimal', '0x16'],
      ['exponent notation', '2e1'],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['an array', ['22']],
      ['an object', { port: 22 }],
      ['a boolean', true],
      ['an over-long digit string', '1'.repeat(10_000)]
    ])('rejects %s with "Invalid port", never truncating or clamping', (_label, port) => {
      expectFailure(target({ port }), 'port', 'Invalid port')
    })
  })

  describe('host', () => {
    it.each([
      ['a hostname', TEST_SSH.HOST, TEST_SSH.HOST],
      ['an IPv4 address', '192.0.2.10', '192.0.2.10'],
      ['an IPv6 address', '2001:db8::1', '2001:db8::1'],
      ['surrounding spaces', `  ${TEST_SSH.HOST}  `, TEST_SSH.HOST],
      ['a name with no hostname grammar', 'not_a_valid_dns_name', 'not_a_valid_dns_name'],
      ['the maximum length', 'h'.repeat(VALIDATION_LIMITS.MAX_HOSTNAME_LENGTH), 'h'.repeat(VALIDATION_LIMITS.MAX_HOSTNAME_LENGTH)]
    ])('accepts %s', (_label, host, expected) => {
      const result = parseSshTarget({ host }, cfg)
      expect(result.ok && result.value.host).toBe(expected)
    })

    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty', ''],
      ['only spaces', '   '],
      ['an inner space', 'exa mple.com'],
      ['a tab', 'example.com\tx'],
      ['a newline', 'example.com\nx'],
      ['a NUL', 'example.com\u0000'],
      ['a DEL', 'example.com\u007f'],
      ['a bidi override', 'example.com\u202e'],
      ['a zero-width space', 'exam\u200bple.com'],
      ['too long', 'h'.repeat(VALIDATION_LIMITS.MAX_HOSTNAME_LENGTH + 1)],
      ['padding past the limit', ` ${'h'.repeat(VALIDATION_LIMITS.MAX_HOSTNAME_LENGTH)}`],
      ['a number', 1234],
      ['an array', [TEST_SSH.HOST]]
    ])('rejects %s with "Invalid host"', (_label, host) => {
      expectFailure(parseSshTarget({ host }, cfg), 'host', 'Invalid host')
    })
  })

  describe('term', () => {
    it.each([
      ['xterm-256color'],
      ['vt100'],
      ['screen.xterm-256color'],
      ['rxvt-unicode+256'],
      ['a_b'],
      ['t'.repeat(64)]
    ])('accepts %s', (term) => {
      const onInvalidTerm = vi.fn()
      const result = parseSshTarget({ host: TEST_SSH.HOST, term }, cfg, { onInvalidTerm })
      expect(result.ok && result.value.term).toBe(term)
      expect(onInvalidTerm).not.toHaveBeenCalled()
    })

    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty', '']
    ])('uses config.ssh.term when %s, without logging', (_label, term) => {
      const onInvalidTerm = vi.fn()
      const result = parseSshTarget({ host: TEST_SSH.HOST, term }, cfg, { onInvalidTerm })
      expect(result.ok && result.value.term).toBe(CONFIG_TERM)
      expect(onInvalidTerm).not.toHaveBeenCalled()
    })

    it.each([
      ['a space', 'xterm 256'],
      ['a semicolon', 'xterm;rm'],
      ['a newline', 'xterm\n'],
      ['too long', 't'.repeat(65)],
      ['a number', 42],
      ['an array', ['xterm']]
    ])('falls back to config.ssh.term and reports %s, never rejecting', (_label, term) => {
      const onInvalidTerm = vi.fn()
      const result = parseSshTarget({ host: TEST_SSH.HOST, term }, cfg, { onInvalidTerm })
      expect(result.ok && result.value.term).toBe(CONFIG_TERM)
      expect(onInvalidTerm).toHaveBeenCalledTimes(1)
    })
  })

  it('checks the host before the port', () => {
    expectFailure(parseSshTarget({ host: '', port: 'bad' }, cfg), 'host', 'Invalid host')
  })
})

describe('parseCredentials', () => {
  it.each([
    [
      'a username and password',
      { username: TEST_USERNAME, password: TEST_PASSWORD },
      { username: TEST_USERNAME, password: TEST_PASSWORD }
    ],
    [
      'a private key with its passphrase',
      { username: TEST_USERNAME, privateKey: TEST_PRIVATE_KEY, passphrase: TEST_PASSPHRASE },
      { username: TEST_USERNAME, privateKey: TEST_PRIVATE_KEY, passphrase: TEST_PASSPHRASE }
    ],
    [
      'a username alone (the method policy decides usability)',
      { username: TEST_USERNAME },
      { username: TEST_USERNAME }
    ],
    [
      'a padded username, trimmed',
      { username: `  ${TEST_USERNAME} `, password: TEST_PASSWORD },
      { username: TEST_USERNAME, password: TEST_PASSWORD }
    ],
    [
      'a password of spaces, kept as it is',
      { username: TEST_USERNAME, password: '   ' },
      { username: TEST_USERNAME, password: '   ' }
    ],
    [
      'empty and null secrets, dropped',
      { username: TEST_USERNAME, password: '', privateKey: null },
      { username: TEST_USERNAME }
    ],
    [
      'a passphrase with no private key, dropped',
      { username: TEST_USERNAME, password: TEST_PASSWORD, passphrase: TEST_PASSPHRASE },
      { username: TEST_USERNAME, password: TEST_PASSWORD }
    ],
    [
      'extra fields, ignored',
      { username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_SSH.HOST, port: 'x' },
      { username: TEST_USERNAME, password: TEST_PASSWORD }
    ]
  ])('accepts %s', (_label, raw, expected) => {
    const result = parseCredentials(raw)
    expect(result.ok).toBe(true)
    expect(result.ok && { ...result.value }).toEqual(expected)
  })

  it.each([
    ['not an object', 'credentials'],
    ['null', null],
    ['an array', [TEST_USERNAME]],
    ['a missing username', { password: TEST_PASSWORD }],
    ['an empty username', { username: '', password: TEST_PASSWORD }],
    ['a username of spaces', { username: '   ', password: TEST_PASSWORD }],
    ['a non-string username', { username: 1, password: TEST_PASSWORD }],
    ['an over-long username', { username: 'u'.repeat(VALIDATION_LIMITS.MAX_USERNAME_LENGTH + 1) }],
    ['a non-string password', { username: TEST_USERNAME, password: 123 }],
    ['an over-long password', { username: TEST_USERNAME, password: 'p'.repeat(VALIDATION_LIMITS.MAX_PASSWORD_LENGTH + 1) }],
    ['a non-string private key', { username: TEST_USERNAME, privateKey: {} }],
    ['an over-long private key', { username: TEST_USERNAME, privateKey: 'k'.repeat(VALIDATION_LIMITS.MAX_PRIVATE_KEY_LENGTH + 1) }],
    ['a non-string passphrase', { username: TEST_USERNAME, privateKey: TEST_PRIVATE_KEY, passphrase: 1 }],
    ['an over-long passphrase', { username: TEST_USERNAME, privateKey: TEST_PRIVATE_KEY, passphrase: 'p'.repeat(VALIDATION_LIMITS.MAX_PASSPHRASE_LENGTH + 1) }],
    ['an inherited username', Object.create({ username: TEST_USERNAME }) as unknown]
  ])('rejects %s with the generic "Invalid credentials"', (_label, raw) => {
    expectFailure(parseCredentials(raw), 'credentials', 'Invalid credentials')
  })

  it('never echoes the input in the error', () => {
    const secret = 'p'.repeat(VALIDATION_LIMITS.MAX_PASSWORD_LENGTH + 1)
    const result = parseCredentials({ username: TEST_USERNAME, password: secret })
    expect(result.ok).toBe(false)
    const error = result.ok ? undefined : result.error
    expect(error?.message).not.toContain(secret)
    expect(error?.detail).not.toContain(secret)
  })
})
