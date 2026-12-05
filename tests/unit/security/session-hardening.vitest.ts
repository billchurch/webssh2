// tests/unit/security/session-hardening.vitest.ts
// Pure decisions behind the session hardening: duplicate session cookies,
// session id renewal at login, credentials in URLs, and the same-origin
// check of the logout route.

import { describe, expect, it } from 'vitest'
import {
  candidateCookieDomains,
  EXPIRY_HEADER_BUDGET_BYTES,
  expiryHeaderBytes,
  GATEWAY_COOKIE_PATHS,
  planCookieExpiries,
  countCookie,
  isHostPrefixedCookie,
  requiresSecureCookie,
  stripCookie
} from '../../../app/security/session-cookie-guard.js'
import { needsSessionRotation } from '../../../app/security/session-rotation.js'
import { findUrlCredentialParams, rawQueryOf } from '../../../app/security/url-credentials.js'
import {
  evaluateSameOriginRequest,
  isGatewayOrUserNavigation
} from '../../../app/security/same-origin-request.js'
import {
  TEST_IPS,
  TEST_PASSWORD,
  TEST_PASSWORD_ALT,
  TEST_PRIVATE_KEY,
  TEST_SSH,
  TEST_USERNAME
} from '../../test-constants.js'

const NAME = 'webssh2.sid'

describe('session cookie guard helpers', () => {
  it('counts a cookie name exactly as sent', () => {
    expect(countCookie(undefined, NAME)).toBe(0)
    expect(countCookie(`${NAME}=a`, NAME)).toBe(1)
    expect(countCookie(`${NAME}=a; other=1; ${NAME}=b`, NAME)).toBe(2)
    expect(countCookie(`WEBSSH2.SID=a; ${NAME}=b`, NAME)).toBe(1)
    expect(countCookie(`x${NAME}=a; ${NAME}x=b`, NAME)).toBe(0)
  })

  it('strips every pair of the name and keeps the rest', () => {
    expect(stripCookie(`${NAME}=a; other=1; ${NAME}=b`, NAME)).toBe('other=1')
    expect(stripCookie(`${NAME}=a; ${NAME}=b`, NAME)).toBeUndefined()
  })

  it('plans host-only copies on the gateway paths first, then parent domains', () => {
    const plan = planCookieExpiries(NAME, 'gw.example.com')
    expect(plan.slice(0, GATEWAY_COOKIE_PATHS.length)).toEqual(
      GATEWAY_COOKIE_PATHS.map((path) => ({ path })))
    expect(plan[GATEWAY_COOKIE_PATHS.length]).toEqual({ path: '/', domain: 'gw.example.com' })
    expect(planCookieExpiries(NAME, TEST_IPS.LOCALHOST)).toEqual(
      GATEWAY_COOKIE_PATHS.map((path) => ({ path })))
  })

  it('keeps the plan within the header budget for the longest host names', () => {
    const longHost = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.example.com`
    const plan = planCookieExpiries(NAME, longHost)
    const bytes = plan.reduce((sum, expiry) => sum + expiryHeaderBytes(NAME, expiry), 0)
    expect(bytes).toBeLessThanOrEqual(EXPIRY_HEADER_BUDGET_BYTES)
    expect(plan.length).toBeGreaterThanOrEqual(GATEWAY_COOKIE_PATHS.length)
  })

  it('skips host names a Set-Cookie Domain cannot carry', () => {
    expect(candidateCookieDomains('gate_way.example.com')).toEqual([])
  })

  it('lists parent domains, none for an IP address', () => {
    expect(candidateCookieDomains('gw.corp.example.com')).toEqual([
      'gw.corp.example.com',
      'corp.example.com',
      'example.com'
    ])
    expect(candidateCookieDomains(TEST_IPS.LOCALHOST)).toEqual([])
    expect(candidateCookieDomains('::1')).toEqual([])
    expect(candidateCookieDomains('localhost')).toEqual([])
  })

  it('recognises cookie name prefixes that need Secure', () => {
    expect(requiresSecureCookie('__Host-webssh2.sid')).toBe(true)
    expect(requiresSecureCookie('__Secure-webssh2.sid')).toBe(true)
    expect(requiresSecureCookie(NAME)).toBe(false)
    expect(isHostPrefixedCookie('__Host-webssh2.sid')).toBe(true)
    expect(isHostPrefixedCookie('__Secure-webssh2.sid')).toBe(false)
  })
})

const basic = (password: string): Record<string, unknown> => ({
  sshCredentials: { username: TEST_USERNAME, password, host: TEST_SSH.HOST, port: TEST_SSH.PORT },
  usedBasicAuth: true
})

describe('needsSessionRotation', () => {

  it('renews an anonymous session', () => {
    expect(needsSessionRotation({ headerOverride: { text: 'x' } }, basic(TEST_PASSWORD))).toBe(true)
  })

  it('keeps a session that already holds the same login, whatever the target', () => {
    const current = {
      ...basic(TEST_PASSWORD),
      sshCredentials: { username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_IPS.PRIVATE_10, port: 2222 }
    }
    expect(needsSessionRotation(current, basic(TEST_PASSWORD))).toBe(false)
  })

  it('renews when the password, key, account or method changes', () => {
    expect(needsSessionRotation(basic(TEST_PASSWORD), basic(TEST_PASSWORD_ALT))).toBe(true)
    const withKey = {
      sshCredentials: { username: TEST_USERNAME, privateKey: TEST_PRIVATE_KEY },
      usedBasicAuth: true
    }
    expect(needsSessionRotation(basic(TEST_PASSWORD), withKey)).toBe(true)
    const post = { sshCredentials: { username: TEST_USERNAME, password: TEST_PASSWORD }, authMethod: 'POST' }
    expect(needsSessionRotation(basic(TEST_PASSWORD), post)).toBe(true)
    const config = {
      sshCredentials: { username: TEST_USERNAME, password: TEST_PASSWORD, credentialSource: 'config' },
      usedBasicAuth: true
    }
    expect(needsSessionRotation(basic(TEST_PASSWORD), config)).toBe(true)
  })
})

describe('findUrlCredentialParams', () => {
  it('finds credential parameters the way the browser parses them', () => {
    expect(findUrlCredentialParams('?host=h&password=p')).toEqual(['password'])
    expect(findUrlCredentialParams('privateKey=k&passphrase=')).toEqual(['privateKey', 'passphrase'])
    expect(findUrlCredentialParams('?pass%77ord=p')).toEqual(['password'])
    expect(findUrlCredentialParams('?a=1&password')).toEqual(['password'])
  })

  it('ignores other parameters and look-alikes', () => {
    expect(findUrlCredentialParams('')).toEqual([])
    expect(findUrlCredentialParams('?host=h&username=u&header=password')).toEqual([])
    expect(findUrlCredentialParams('?Password=p&password[]=p&userpassword=p')).toEqual([])
  })

  it('takes the raw query of a URL', () => {
    expect(rawQueryOf('/ssh/?a=b')).toBe('?a=b')
    expect(rawQueryOf('/ssh/')).toBe('')
  })
})

describe('evaluateSameOriginRequest', () => {
  it.each([
    [{ secFetchSite: 'same-origin', origin: undefined }, true],
    [{ secFetchSite: 'none', origin: undefined }, true],
    [{ secFetchSite: undefined, origin: undefined }, true],
    [{ secFetchSite: 'SAME-ORIGIN', origin: undefined }, true],
    [{ secFetchSite: 'same-site', origin: undefined }, false],
    [{ secFetchSite: 'cross-site', origin: undefined }, false],
    [{ secFetchSite: 'cross-site', origin: 'https://evil.example' }, false],
    [{ secFetchSite: 'bogus', origin: undefined }, false],
    [{ secFetchSite: undefined, origin: 'https://evil.example' }, false],
    [{ secFetchSite: undefined, origin: 'null' }, false]
  ])('%o -> accepted %s', (request, accepted) => {
    expect(evaluateSameOriginRequest(request).ok).toBe(accepted)
  })
})

describe('isGatewayOrUserNavigation', () => {
  it('is true only when the browser says same-origin or none', () => {
    expect(isGatewayOrUserNavigation('same-origin')).toBe(true)
    expect(isGatewayOrUserNavigation(' None ')).toBe(true)
    expect(isGatewayOrUserNavigation(undefined)).toBe(false)
    expect(isGatewayOrUserNavigation('cross-site')).toBe(false)
    expect(isGatewayOrUserNavigation('same-site')).toBe(false)
  })
})
