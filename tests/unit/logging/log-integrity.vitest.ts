// tests/unit/logging/log-integrity.vitest.ts
// Log records keep their shape whatever text they carry: syslog structured
// data, the stdout JSON line, long reasons and debug output

import { describe, expect, it } from 'vitest'
import createDebug from 'debug'
import { formatSyslogMessage, escapeStructuredValue } from '../../../app/logging/syslog-formatter.js'
import { formatStructuredLog } from '../../../app/logging/formatter.js'
import { escapeDebugText } from '../../../app/logging/debug-escaping.js'
import { createNamespacedDebug } from '../../../app/logger.js'
import { TEST_NETWORK, TEST_USERNAME } from '../../test-constants.js'

const BACKSLASH = String.fromCodePoint(0x5c)
const FIXED_CLOCK = (): Date => new Date('2026-01-01T00:00:00.000Z')

/** RFC 5424 PARAM-VALUE reader: \" \\ \] are escapes, the first bare " ends it */
const readParamValue = (record: string, name: string): string | null => {
  const start = record.indexOf(`${name}="`)
  if (start === -1) {
    return null
  }
  let value = ''
  for (let i = start + name.length + 2; i < record.length; i++) {
    const character = record.charAt(i)
    if (character === BACKSLASH && ['"', BACKSLASH, ']'].includes(record.charAt(i + 1))) {
      value += record.charAt(i + 1)
      i++
    } else if (character === '"') {
      return value
    } else {
      value += character
    }
  }
  return null
}

const syslogFor = (fields: Record<string, string>): string => {
  const result = formatSyslogMessage(JSON.stringify({ level: 'info', event: 'auth_attempt', ...fields }))
  if (!result.ok) {
    throw result.error
  }
  return result.value
}

describe('syslog structured data', () => {
  it('keeps a value that ends in a backslash inside its quotes', () => {
    const username = `${TEST_USERNAME}${BACKSLASH}`
    const record = syslogFor({ username, client_ip: TEST_NETWORK.CLIENT_CONTEXT_IP })
    expect(readParamValue(record, 'username')).toBe(username)
    expect(readParamValue(record, 'client_ip')).toBe(TEST_NETWORK.CLIENT_CONTEXT_IP)
  })

  it.each([`x${BACKSLASH}]`, `x${BACKSLASH}"`, `${BACKSLASH}${BACKSLASH}]`])(
    'round-trips %s and keeps one structured-data element',
    (username) => {
      const record = syslogFor({ username })
      expect(readParamValue(record, 'username')).toBe(username)
      // Every ] inside the value is escaped, so the first bare ] closes the element
      expect(escapeStructuredValue(username)).not.toMatch(/(^|[^\\])(\\\\)*\]/)
    }
  )
})

const format = (username: string): string => {
  const result = formatStructuredLog(
    { level: 'info', event: 'auth_attempt', context: { username } },
    { clock: FIXED_CLOCK }
  )
  if (!result.ok) {
    throw result.error
  }
  return result.value
}

describe('stdout JSON line', () => {
  it.each([
    ['NEL', '\u0085'],
    ['CSI', '\u009b'],
    ['DEL', '\u007f'],
    ['LINE SEPARATOR', '\u2028'],
    ['PARAGRAPH SEPARATOR', '\u2029']
  ])(String.raw`writes %s as \uXXXX and still parses to the same value`, (_name, character) => {
    const username = `${TEST_USERNAME}${character}{"event":"auth_success"}`
    const line = format(username)
    expect(line).not.toContain(character)
    expect(line).toContain(`${BACKSLASH}u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`)
    for (const breaking of ['\n', '\r', '\u0085', '\u2028', '\u2029']) {
      expect(line).not.toContain(breaking)
    }
    expect((JSON.parse(line) as { username: string }).username).toBe(username)
  })
})

describe('long reasons', () => {
  it('keeps the record and cuts a reason past 512 characters', () => {
    const result = formatStructuredLog(
      { level: 'warn', event: 'connection_failure', context: { status: 'failure', reason: 'A'.repeat(600) } },
      { clock: FIXED_CLOCK }
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      const reason = (JSON.parse(result.value) as { reason: string }).reason
      expect(reason.length).toBeLessThanOrEqual(512)
      expect(reason.startsWith('AAAA')).toBe(true)
    }
  })

  it('never ends a cut reason on half a surrogate pair', () => {
    const result = formatStructuredLog(
      { level: 'warn', event: 'error', context: { reason: '\u{1F600}'.repeat(400) } },
      { clock: FIXED_CLOCK }
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).not.toMatch(/\\ud83d"/)
    }
  })

  it('leaves out an empty reason instead of dropping the record', () => {
    const result = formatStructuredLog(
      { level: 'warn', event: 'error', context: { status: 'failure', reason: '' } },
      { clock: FIXED_CLOCK }
    )
    expect(result.ok).toBe(true)
  })
})

describe('debug output', () => {
  it('escapes control characters in text', () => {
    expect(escapeDebugText(`bob\n{"event":"auth_success"}\u0085`, false))
      .toBe(String.raw`bob\u000a{"event":"auth_success"}\u0085`)
    expect(escapeDebugText('\u001b[31m', true)).toBe('\u001b[31m')
    expect(escapeDebugText('\u001b[31m', false)).toBe(String.raw`\u001b[31m`)
  })

  it.each([
    ['createNamespacedDebug', (): ReturnType<typeof createDebug> => createNamespacedDebug('test:log-integrity')],
    ['the debug module', (): ReturnType<typeof createDebug> => createDebug('webssh2:test:raw-debug')]
  ])('writes one line per call from %s whatever a string argument holds', (_source, make) => {
    const lines: string[] = []
    const log = make()
    log.enabled = true
    log.useColors = false
    log.log = (...args: unknown[]): void => {
      lines.push(args.map(String).join(' '))
    }
    const forged = `${TEST_USERNAME}\n{"ts":"x","event":"auth_success","username":"root"}`

    log('Authenticating user:', forged)
    log(`Template: ${forged}`)
    log('Format %s', forged)
    log('Error:', new Error(forged))

    expect(lines).toHaveLength(4)
    for (const line of lines) {
      expect(line).not.toMatch(/[\n\r]/)
      expect(line).toContain(String.raw`\u000a{"ts"`)
    }
  })
})
