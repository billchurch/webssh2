// tests/unit/security/socket-origin.vitest.ts
// Pure decision for Socket.IO handshakes: Origin classification and token

import { describe, it, expect } from 'vitest'
import {
  buildSocketOriginPolicy,
  classifySocketOrigin,
  evaluateSocketHandshake,
  type SocketHandshakeRequest,
  type SocketOriginRequest
} from '../../../app/security/socket-origin.js'
import { issueSocketToken } from '../../../app/security/socket-token.js'
import { TEST_IPS, TEST_PORTS, TEST_SECRET } from '../../test-constants.js'

const PORT = TEST_PORTS.webssh2
const OTHER_PORT = TEST_PORTS.alternateWebssh2
const GATEWAY = `https://gw.example.com:${PORT}`
const PORTAL = 'https://portal.example.com'
const SIBLING = 'https://other.example.com'
const V6_ORIGIN = `http://[${TEST_IPS.LOCALHOST_V6}]:${PORT}`
const WILDCARD_DEFAULT = ['*:*']

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0)
const MAX_AGE_MS = 60 * 60 * 1000
const SESSION_TOKEN = issueSocketToken(TEST_SECRET, NOW)
const PAGE_TOKEN = issueSocketToken(TEST_SECRET, NOW)
const OTHER_TOKEN = issueSocketToken(TEST_SECRET, NOW)

type Decision = ReturnType<typeof evaluateSocketHandshake>

/** Flat test input: the origin headers, the presented token and the session's state. */
interface Input extends SocketOriginRequest {
  readonly presentedToken: unknown
  readonly sessionToken: unknown
  readonly sessionHasData: boolean
}

const input = (overrides: Partial<Input> = {}): Input => ({
  origin: undefined,
  secFetchSite: undefined,
  hasFetchMetadata: false,
  presentedToken: undefined,
  sessionToken: SESSION_TOKEN,
  sessionHasData: true,
  ...overrides
})

const toRequest = (value: Input): SocketHandshakeRequest => ({
  origin: value.origin,
  secFetchSite: value.secFetchSite,
  hasFetchMetadata: value.hasFetchMetadata,
  presentedToken: value.presentedToken,
  token: {
    sessionToken: value.sessionToken,
    sessionHasData: value.sessionHasData,
    secret: TEST_SECRET,
    nowMs: NOW,
    maxAgeMs: MAX_AGE_MS
  }
})

const browser = (origin: string | undefined, overrides: Partial<Input> = {}): Partial<Input> => ({
  origin,
  hasFetchMetadata: true,
  secFetchSite: 'same-origin',
  ...overrides
})

const decide = (overrides: Partial<Input>, origins: readonly string[] = WILDCARD_DEFAULT): Decision =>
  evaluateSocketHandshake(toRequest(input(overrides)), buildSocketOriginPolicy(origins))

const stepOf = (result: Decision): string =>
  result.ok ? `accept:${result.value}` : `reject:${result.error.step}`

describe('buildSocketOriginPolicy', () => {
  it('drops wildcards and junk, canonicalizes concrete origins', () => {
    const policy = buildSocketOriginPolicy([
      '*:*', '*.*', '*', 'https://*.example.com', '', 'null', 'ftp://x.example.com',
      'HTTPS://Portal.Example.com:443/', 'https://portal.example.com'
    ])
    expect(policy.allowedOrigins).toEqual([PORTAL])
  })

  it('expands a legacy host:port entry to both schemes', () => {
    expect(buildSocketOriginPolicy([`localhost:${PORT}`]).allowedOrigins).toEqual([
      `http://localhost:${PORT}`,
      `https://localhost:${PORT}`
    ])
  })
})

const classify = (overrides: Partial<Input>, origins = WILDCARD_DEFAULT): string => {
  const result = classifySocketOrigin(input(overrides), buildSocketOriginPolicy(origins))
  return result.ok ? `ok:${result.value}` : `reject:${result.error.step}`
}

describe('classifySocketOrigin (engine.io handshake, headers only)', () => {

  it('lets a non-browser request through', () => {
    expect(classify({})).toBe('ok:non-browser')
  })

  it('passes browser requests on to the token check', () => {
    expect(classify({ origin: GATEWAY, hasFetchMetadata: false })).toBe('ok:needs-token')
    expect(classify({ hasFetchMetadata: true, secFetchSite: 'same-origin' })).toBe('ok:needs-token')
  })

  it.each(['same-site', 'cross-site', 'none', undefined])(
    'rejects a no-Origin browser request with Sec-Fetch-Site %s',
    (secFetchSite) => {
      expect(classify({ hasFetchMetadata: true, secFetchSite })).toBe('reject:unverified-cross-site')
    }
  )

  it('marks a listed origin', () => {
    expect(classify({ origin: PORTAL }, [PORTAL])).toBe('ok:listed-origin')
  })
})

describe('evaluateSocketHandshake', () => {
  describe('non-browser clients (no Origin, no Sec-Fetch-*)', () => {
    it('are accepted without a token', () => {
      expect(stepOf(decide({ sessionToken: undefined }))).toBe('accept:non-browser')
    })
  })

  describe('browser handshakes, default *:*', () => {
    it('accept the session token from the gateway page', () => {
      expect(stepOf(decide(browser(GATEWAY, { presentedToken: SESSION_TOKEN })))).toBe('accept:session-token')
    })

    it('accept the token on the polling handshake, which has no Origin', () => {
      expect(stepOf(decide(browser(undefined, { presentedToken: SESSION_TOKEN })))).toBe('accept:session-token')
    })

    it('accept the token whatever the Origin port or scheme (proxies)', () => {
      expect(
        stepOf(decide(browser(`http://gw.example.com:${OTHER_PORT}`, { presentedToken: SESSION_TOKEN })))
      ).toBe('accept:session-token')
    })

    it.each([
      ['no token', undefined],
      ['an empty token', ''],
      ['a non-string token', 42],
      ['an object token', { token: SESSION_TOKEN }],
      ['an oversized token', 'a'.repeat(200)]
    ])('reject %s', (_label, presentedToken) => {
      expect(stepOf(decide(browser(SIBLING, { presentedToken })))).toBe('reject:missing-token')
    })

    it('reject a token from another session', () => {
      expect(stepOf(decide(browser(SIBLING, { presentedToken: OTHER_TOKEN })))).toBe('reject:token-mismatch')
    })

    it('reject a token that differs only in case', () => {
      const flipped = SESSION_TOKEN.replace(/[a-z]/, (c) => c.toUpperCase())
      const presented = flipped === SESSION_TOKEN ? OTHER_TOKEN : flipped
      expect(stepOf(decide(browser(GATEWAY, { presentedToken: presented })))).toBe('reject:token-mismatch')
    })

    it('accept a signed page token only while the session is empty', () => {
      const page = { presentedToken: PAGE_TOKEN, sessionToken: undefined }
      expect(stepOf(decide(browser(GATEWAY, { ...page, sessionHasData: false })))).toBe('accept:signed-token')
      expect(stepOf(decide(browser(GATEWAY, { ...page, sessionHasData: true })))).toBe('reject:no-session-token')
      expect(stepOf(decide(browser(GATEWAY, { presentedToken: PAGE_TOKEN })))).toBe('reject:token-mismatch')
    })

    it('reject an unsigned token on an empty session', () => {
      const forged = { presentedToken: 'v1.abc.def.ghi', sessionToken: undefined, sessionHasData: false }
      expect(stepOf(decide(browser(GATEWAY, forged)))).toBe('reject:token-mismatch')
    })

    it('reject a same-site page that rides the cookie without the token', () => {
      expect(
        stepOf(decide(browser('https://gw.example.com', { secFetchSite: undefined, hasFetchMetadata: false })))
      ).toBe('reject:missing-token')
    })

    it('handle IPv6 origins like any other', () => {
      expect(stepOf(decide(browser(V6_ORIGIN, { presentedToken: SESSION_TOKEN })))).toBe('accept:session-token')
      expect(stepOf(decide(browser(V6_ORIGIN)))).toBe('reject:missing-token')
    })
  })

  describe('explicit http.origins allowlist', () => {
    const origins = [PORTAL]

    it('accepts a listed origin without a token', () => {
      expect(stepOf(decide(browser(PORTAL, { secFetchSite: 'cross-site' }), origins))).toBe('accept:listed-origin')
      expect(stepOf(decide(browser('https://PORTAL.example.com:443'), origins))).toBe('accept:listed-origin')
    })

    it('needs the token for an unlisted origin', () => {
      expect(stepOf(decide(browser(`${PORTAL}:${OTHER_PORT}`), origins))).toBe('reject:missing-token')
      expect(stepOf(decide(browser('http://portal.example.com'), origins))).toBe('reject:missing-token')
      expect(
        stepOf(decide(browser(GATEWAY, { presentedToken: SESSION_TOKEN }), origins))
      ).toBe('accept:session-token')
    })

    it('matches legacy host:port entries on either scheme', () => {
      expect(
        stepOf(decide(browser(`${PORTAL}:${OTHER_PORT}`), [`portal.example.com:${OTHER_PORT}`]))
      ).toBe('accept:listed-origin')
    })
  })

  describe('null and malformed Origin', () => {
    it.each(['null', 'NULL', ' null '])('rejects %j even with the token or when listed', (origin) => {
      expect(stepOf(decide(browser(origin, { presentedToken: SESSION_TOKEN }), ['null', PORTAL]))).toBe(
        'reject:null-origin'
      )
    })

    it.each([
      '',
      'not a url',
      'file://',
      'chrome-extension://abcdef',
      `${PORTAL}/path`,
      `${PORTAL}, ${SIBLING}`,
      'https://user@portal.example.com',
      '*'
    ])('rejects %j even with the token', (origin) => {
      expect(stepOf(decide(browser(origin, { presentedToken: SESSION_TOKEN }), [PORTAL]))).toBe(
        'reject:malformed-origin'
      )
    })
  })
})
