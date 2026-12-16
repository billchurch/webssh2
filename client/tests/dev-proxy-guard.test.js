/**
 * The dev server's /ssh/socket.io proxy guard (client/src/dev-proxy-guard.mjs):
 * Vite skips its Host check for proxied WebSocket upgrades, so the guard
 * admits only the dev page's own requests.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert'

import {
  createDevProxyBypass,
  hostnameOf,
  isAllowedHostname,
  isDevProxyRequestAllowed
} from '../client/src/dev-proxy-guard.mjs'

describe('hostnameOf', () => {
  it('returns the lower-cased hostname without the port', () => {
    assert.strictEqual(hostnameOf('LocalHost:3000'), 'localhost')
    assert.strictEqual(hostnameOf('127.0.0.1:3000'), '127.0.0.1')
  })

  it('strips IPv6 brackets', () => {
    assert.strictEqual(hostnameOf('[::1]:3000'), '::1')
  })

  it('rejects missing and malformed Host headers', () => {
    assert.strictEqual(hostnameOf(undefined), null)
    assert.strictEqual(hostnameOf(''), null)
    assert.strictEqual(hostnameOf('user@localhost:3000'), null)
    assert.strictEqual(hostnameOf('localhost:3000/path'), null)
    assert.strictEqual(hostnameOf('local host'), null)
  })
})

describe('isAllowedHostname', () => {
  it('accepts localhost, *.localhost and IP addresses, as Vite does', () => {
    for (const host of [
      'localhost',
      'dev.localhost',
      '127.0.0.1',
      '::1',
      '192.0.2.10'
    ]) {
      assert.strictEqual(isAllowedHostname(host), true, host)
    }
  })

  it('rejects other names unless listed', () => {
    assert.strictEqual(isAllowedHostname('evil.example'), false)
    assert.strictEqual(isAllowedHostname('localhost.evil.example'), false)
    assert.strictEqual(isAllowedHostname(null), false)
    assert.strictEqual(isAllowedHostname('dev.lan', ['dev.lan']), true)
    assert.strictEqual(isAllowedHostname('a.dev.lan', ['.dev.lan']), true)
    assert.strictEqual(isAllowedHostname('dev.lan', ['.dev.lan']), true)
    assert.strictEqual(isAllowedHostname('xdev.lan', ['.dev.lan']), false)
  })
})

describe('isDevProxyRequestAllowed', () => {
  it('allows a WebSocket upgrade from the dev page itself', () => {
    const headers = { host: 'localhost:3000', origin: 'http://localhost:3000' }
    assert.strictEqual(isDevProxyRequestAllowed(headers), true)
  })

  it('allows the dev page reached by IP address (--host <address>)', () => {
    const headers = {
      host: '192.0.2.10:3000',
      origin: 'http://192.0.2.10:3000'
    }
    assert.strictEqual(isDevProxyRequestAllowed(headers), true)
  })

  it('allows a same-origin browser request sent without Origin', () => {
    const headers = { host: 'localhost:3000', 'sec-fetch-site': 'same-origin' }
    assert.strictEqual(isDevProxyRequestAllowed(headers), true)
  })

  it('refuses another site open in the browser', () => {
    const headers = { host: 'localhost:3000', origin: 'https://evil.example' }
    assert.strictEqual(isDevProxyRequestAllowed(headers), false)
  })

  it('refuses another local port (a different origin)', () => {
    const headers = { host: 'localhost:3000', origin: 'http://localhost:8080' }
    assert.strictEqual(isDevProxyRequestAllowed(headers), false)
  })

  it('refuses a DNS-rebinding page even though it is same-origin', () => {
    const headers = {
      host: 'evil.example:3000',
      origin: 'http://evil.example:3000'
    }
    assert.strictEqual(isDevProxyRequestAllowed(headers), false)
  })

  it('refuses null, malformed and non-http origins', () => {
    for (const origin of [
      'null',
      'not a url',
      'file://localhost:3000',
      'http://localhost:3000/x'
    ]) {
      const headers = { host: 'localhost:3000', origin }
      assert.strictEqual(isDevProxyRequestAllowed(headers), false, origin)
    }
  })

  it('allows a request without Origin or fetch metadata', () => {
    // A page on http://<address>:3000 is not a secure context, so its
    // same-origin polling GET carries neither header.
    const headers = { host: '192.0.2.10:3000' }
    assert.strictEqual(isDevProxyRequestAllowed(headers), true)
  })

  it('refuses a request without Origin whose fetch metadata is cross-site', () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      const headers = { host: 'localhost:3000', 'sec-fetch-site': site }
      assert.strictEqual(isDevProxyRequestAllowed(headers), false, site)
    }
  })

  it('refuses a request without a Host header', () => {
    assert.strictEqual(
      isDevProxyRequestAllowed({ origin: 'http://localhost:3000' }),
      false
    )
  })

  it('honours the configured allowedHosts', () => {
    const headers = { host: 'dev.lan:3000', origin: 'http://dev.lan:3000' }
    assert.strictEqual(isDevProxyRequestAllowed(headers), false)
    assert.strictEqual(isDevProxyRequestAllowed(headers, ['dev.lan']), true)
  })
})

describe('createDevProxyBypass', () => {
  it('returns false (Vite answers 404) to refuse and undefined to proxy', () => {
    const bypass = createDevProxyBypass()
    const ok = {
      headers: { host: 'localhost:3000', origin: 'http://localhost:3000' }
    }
    const bad = {
      headers: { host: 'localhost:3000', origin: 'https://evil.example' }
    }
    assert.strictEqual(bypass(ok), undefined)
    assert.strictEqual(bypass(bad), false)
  })
})
