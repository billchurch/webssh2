/**
 * The dev server's /ssh/socket.io proxy guard (client/src/dev-proxy-guard.mjs):
 * Vite skips its Host check for proxied WebSocket upgrades, so the guard
 * refuses requests that another site sent.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert'

import {
  createDevProxyBypass,
  hostnameOf,
  isAllowedHostname,
  isSafeAllowedHost,
  isDevProxyRequestAllowed,
  parseAllowedHosts,
  singleHeader,
  unsafeAllowedHosts
} from '../client/src/dev-proxy-guard.mjs'

const DEV_HOST = 'localhost:3000'
const DEV_ORIGIN = 'http://localhost:3000'

/** An HTTP request (Socket.IO polling) with these headers. */
const http = (headers, extra = {}) => ({ headers, upgrade: false, ...extra })
/** A WebSocket upgrade with these headers. */
const ws = (headers, extra = {}) => ({ headers, upgrade: true, ...extra })

const allowed = (request, hosts) => isDevProxyRequestAllowed(request, hosts)

describe('hostnameOf', () => {
  it('returns the lower-cased hostname without the port', () => {
    assert.strictEqual(hostnameOf('LocalHost:3000'), 'localhost')
    assert.strictEqual(hostnameOf('127.0.0.1:3000'), '127.0.0.1')
  })

  it('strips IPv6 brackets', () => {
    assert.strictEqual(hostnameOf('[::1]:3000'), '::1')
    assert.strictEqual(hostnameOf('[::1]'), '::1')
  })

  it('refuses hosts that are not in canonical form', () => {
    for (const host of [
      '127.1:3000',
      '0x7f.0.0.1:3000',
      '[0:0::1]:3000',
      'localhost:',
      '[::1]:'
    ]) {
      assert.strictEqual(hostnameOf(host), null, host)
    }
  })

  it('accepts explicit default ports', () => {
    assert.strictEqual(hostnameOf('localhost:80'), 'localhost')
    assert.strictEqual(hostnameOf('localhost:443'), 'localhost')
  })

  it('rejects missing and malformed Host headers', () => {
    for (const host of [
      undefined,
      '',
      'user@localhost:3000',
      'localhost:3000/path',
      'local host',
      'localhost?x',
      'localhost#x',
      'localhost\\x'
    ]) {
      assert.strictEqual(hostnameOf(host), null, String(host))
    }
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
    assert.strictEqual(isAllowedHostname('localhost.'), false)
    assert.strictEqual(isAllowedHostname('0.0.0.0'), false)
    assert.strictEqual(isAllowedHostname('::'), false)
    assert.strictEqual(isAllowedHostname('0.0.0.0', ['0.0.0.0']), false)
    assert.strictEqual(isAllowedHostname(null), false)
    assert.strictEqual(isAllowedHostname('dev.lan', ['dev.lan']), true)
    // Suffix entries are ignored, however many labels they have.
    const suffixes = ['.dev.example.lan', '.co.uk', '.asso.eu.org']
    for (const host of [
      'a.dev.example.lan',
      'dev.example.lan',
      'evil.co.uk',
      'x.asso.eu.org'
    ]) {
      assert.strictEqual(isAllowedHostname(host, suffixes), false, host)
    }
    // localhost and *.localhost need no entry.
    assert.strictEqual(isAllowedHostname('app.localhost', []), true)
  })
})

describe('isSafeAllowedHost', () => {
  it('keeps exact names and IP literals', () => {
    for (const entry of [
      'localhost',
      'mybox',
      'dev.lan',
      'a.b.example',
      '::1',
      '127.0.0.1'
    ]) {
      assert.strictEqual(isSafeAllowedHost(entry), true, entry)
    }
  })

  it('drops entries that would let any rebinding name through', () => {
    for (const entry of [
      '.',
      '.com',
      '.lan',
      'dev.lan.',
      '..lan',
      '*',
      '*.example.com',
      '.dev.lan',
      '.co.uk',
      '.github.io',
      '.asso.eu.org',
      '.dev.example.lan',
      'TRUE',
      'True',
      'true',
      '',
      'a b.lan',
      'dev.lan:3000',
      true
    ]) {
      assert.strictEqual(isSafeAllowedHost(entry), false, String(entry))
    }
  })
})

describe('unsafeAllowedHosts', () => {
  it('returns nothing for a safe list', () => {
    assert.deepStrictEqual(
      unsafeAllowedHosts(['localhost', 'mybox', 'dev.lan', '127.0.0.1', '::1']),
      []
    )
  })

  it('returns the unsafe entries, or all of a non-list', () => {
    const unsafe = unsafeAllowedHosts([
      'dev.lan',
      '.',
      '.asso.eu.org',
      'dev.lan.'
    ])
    assert.strictEqual(unsafe.length, 3)
    assert.match(unsafe[0], /^\. \(suffix entries are not allowed/)
    assert.match(unsafe[1], /^\.asso\.eu\.org \(.*list exact host names/)
    assert.match(unsafe[2], /^dev\.lan\. \(trailing dot/)
    assert.deepStrictEqual(unsafeAllowedHosts(true), ['true ("any host")'])
  })
})

describe('singleHeader', () => {
  it('passes single values and absence through', () => {
    assert.strictEqual(singleHeader('a'), 'a')
    assert.strictEqual(singleHeader(['a']), 'a')
    assert.strictEqual(singleHeader(undefined), undefined)
  })

  it('returns null for repeated values', () => {
    assert.strictEqual(singleHeader(['a', 'b']), null)
    assert.strictEqual(singleHeader([]), null)
  })
})

describe('isDevProxyRequestAllowed: the dev page itself', () => {
  it('allows its WebSocket upgrade', () => {
    assert.strictEqual(
      allowed(ws({ host: DEV_HOST, origin: DEV_ORIGIN })),
      true
    )
  })

  it('allows it when reached by IP address (--host <address>)', () => {
    const headers = {
      host: '192.0.2.10:3000',
      origin: 'http://192.0.2.10:3000'
    }
    assert.strictEqual(allowed(ws(headers)), true)
  })

  it('allows a same-origin polling GET without Origin', () => {
    const headers = { host: DEV_HOST, 'sec-fetch-site': 'same-origin' }
    assert.strictEqual(allowed(http(headers)), true)
  })

  it('allows a polling GET with no Origin and no fetch metadata', () => {
    // A page on http://<address>:3000 is not potentially trustworthy, so
    // its same-origin GET carries neither header.
    assert.strictEqual(allowed(http({ host: '192.0.2.10:3000' })), true)
  })

  it('compares origins after canonicalising case and default ports', () => {
    const upper = { host: DEV_HOST, origin: 'http://LOCALHOST:3000' }
    assert.strictEqual(allowed(ws(upper)), true)
    const port80 = { host: 'localhost:80', origin: 'http://localhost' }
    assert.strictEqual(allowed(ws(port80)), true)
    const tls = { host: 'localhost:443', origin: 'https://localhost' }
    assert.strictEqual(allowed(ws(tls, { protocol: 'https:' })), true)
  })

  it('accepts a mixed-case Sec-Fetch-Site', () => {
    const headers = { host: DEV_HOST, 'sec-fetch-site': ' Same-Origin ' }
    assert.strictEqual(allowed(http(headers)), true)
  })
})

describe('isDevProxyRequestAllowed: other sites', () => {
  it('refuses a foreign Origin', () => {
    const headers = { host: DEV_HOST, origin: 'https://evil.example' }
    assert.strictEqual(allowed(ws(headers)), false)
    assert.strictEqual(allowed(http(headers)), false)
  })

  it('refuses another local port (a different origin)', () => {
    const headers = { host: DEV_HOST, origin: 'http://localhost:8080' }
    assert.strictEqual(allowed(ws(headers)), false)
  })

  it('refuses another scheme on the same host and port', () => {
    const https = { host: DEV_HOST, origin: 'https://localhost:3000' }
    assert.strictEqual(allowed(ws(https)), false)
    const http80 = { host: 'dev.lan', origin: 'http://dev.lan' }
    assert.strictEqual(
      allowed(ws(http80, { protocol: 'https:' }), ['dev.lan']),
      false
    )
  })

  it('refuses a DNS-rebinding page even though it is same-origin', () => {
    const headers = {
      host: 'evil.example:3000',
      origin: 'http://evil.example:3000'
    }
    assert.strictEqual(allowed(ws(headers)), false)
  })

  it('refuses null, malformed, non-http and non-bare origins', () => {
    for (const origin of [
      'null',
      'not a url',
      'file://localhost:3000',
      'http://localhost:3000/',
      'http://localhost:3000/x',
      'http://user@localhost:3000',
      'http://localhost:3000?x',
      'http://localhost:3000, https://evil.example',
      'http://localhost:3000?',
      'http://localhost:3000#',
      'http://@localhost:3000',
      'http:\\\\localhost:3000',
      'http://localhost:3000\\'
    ]) {
      const headers = { host: DEV_HOST, origin }
      assert.strictEqual(allowed(ws(headers)), false, origin)
    }
  })

  it('refuses a WebSocket upgrade without Origin', () => {
    assert.strictEqual(allowed(ws({ host: DEV_HOST })), false)
    const same = { host: DEV_HOST, 'sec-fetch-site': 'same-origin' }
    assert.strictEqual(allowed(ws(same)), false)
  })

  it('refuses a GET without Origin whose fetch metadata is not same-origin', () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      const headers = { host: DEV_HOST, 'sec-fetch-site': site }
      assert.strictEqual(allowed(http(headers)), false, site)
    }
  })

  it('treats any Sec-Fetch-* header as a browser, as the gateway does', () => {
    const headers = { host: DEV_HOST, 'sec-fetch-mode': 'no-cors' }
    assert.strictEqual(allowed(http(headers)), false)
  })

  it('refuses repeated header values', () => {
    const origins = {
      host: DEV_HOST,
      origin: [DEV_ORIGIN, 'https://evil.example']
    }
    assert.strictEqual(allowed(ws(origins)), false)
    const sites = {
      host: DEV_HOST,
      'sec-fetch-site': ['same-origin', 'cross-site']
    }
    assert.strictEqual(allowed(http(sites)), false)
    const hosts = { host: [DEV_HOST, 'evil.example'], origin: DEV_ORIGIN }
    assert.strictEqual(allowed(ws(hosts)), false)
  })

  it('refuses repeated headers as Node joins them', () => {
    const origins = {
      host: DEV_HOST,
      origin: `${DEV_ORIGIN}, https://evil.example`
    }
    assert.strictEqual(allowed(http(origins)), false)
    const sites = {
      host: DEV_HOST,
      'sec-fetch-site': 'same-origin, cross-site'
    }
    assert.strictEqual(allowed(http(sites)), false)
  })

  it('ignores unsafe allowedHosts entries from any source', () => {
    const headers = {
      host: 'attacker.example.:3000',
      origin: 'http://attacker.example.:3000'
    }
    assert.strictEqual(allowed(ws(headers), ['.']), false)
    const com = { host: 'evil.com:3000', origin: 'http://evil.com:3000' }
    assert.strictEqual(allowed(ws(com), ['.com']), false)
  })

  it('refuses the unspecified address as Host', () => {
    assert.strictEqual(allowed(http({ host: '0.0.0.0:3000' })), false)
    const mapped = { host: '[::ffff:0:0]:3000' }
    assert.strictEqual(allowed(http(mapped)), false)
    const v6 = { host: '[::]:3000', origin: 'http://[::]:3000' }
    assert.strictEqual(allowed(ws(v6)), false)
  })

  it('refuses a request without a Host header', () => {
    assert.strictEqual(allowed(ws({ origin: DEV_ORIGIN })), false)
  })

  it('honours the configured allowedHosts', () => {
    const headers = { host: 'dev.lan:3000', origin: 'http://dev.lan:3000' }
    assert.strictEqual(allowed(ws(headers)), false)
    assert.strictEqual(allowed(ws(headers), ['dev.lan']), true)
  })
})

describe('createDevProxyBypass', () => {
  const socket = { encrypted: false }

  it('returns false (Vite answers 404) to refuse and undefined to proxy', () => {
    const bypass = createDevProxyBypass()
    const ok = { headers: { host: DEV_HOST, origin: DEV_ORIGIN }, socket }
    const bad = {
      headers: { host: DEV_HOST, origin: 'https://evil.example' },
      socket
    }
    assert.strictEqual(bypass(ok, undefined), undefined)
    assert.strictEqual(bypass(bad, undefined), false)
  })

  it('treats a call without res as a WebSocket upgrade', () => {
    const bypass = createDevProxyBypass()
    const noOrigin = { headers: { host: DEV_HOST }, socket }
    assert.strictEqual(bypass(noOrigin, undefined), false)
    assert.strictEqual(bypass(noOrigin, {}), undefined)
    const upgrade = {
      headers: { host: DEV_HOST, upgrade: 'websocket' },
      socket
    }
    assert.strictEqual(bypass(upgrade, {}), false)
  })

  it('reads the allowed hosts at request time', () => {
    let hosts = []
    const bypass = createDevProxyBypass(() => hosts)
    const req = {
      headers: { host: 'dev.lan:3000', origin: 'http://dev.lan:3000' },
      socket
    }
    assert.strictEqual(bypass(req, undefined), false)
    hosts = ['dev.lan']
    assert.strictEqual(bypass(req, undefined), undefined)
  })

  it('ignores allowedHosts: true and keeps checking', () => {
    const bypass = createDevProxyBypass(() => true)
    const req = {
      headers: {
        host: 'evil.example:3000',
        origin: 'http://evil.example:3000'
      },
      socket
    }
    assert.strictEqual(bypass(req, undefined), false)
  })

  it('expects an https Origin on a TLS socket', () => {
    const bypass = createDevProxyBypass()
    const req = {
      headers: { host: DEV_HOST, origin: DEV_ORIGIN },
      socket: { encrypted: true }
    }
    assert.strictEqual(bypass(req, undefined), false)
  })
})

describe('parseAllowedHosts', () => {
  it('splits, trims and lower-cases a comma-separated list', () => {
    assert.deepStrictEqual(parseAllowedHosts(' Dev.lan, MyBox ,,'), [
      'dev.lan',
      'mybox'
    ])
  })

  it('keeps unsafe entries so the start-up check names them', () => {
    const entries = parseAllowedHosts('ok.lan,.example.com,true,dev.lan:3000')
    assert.deepStrictEqual(entries, [
      'ok.lan',
      '.example.com',
      'true',
      'dev.lan:3000'
    ])
    assert.strictEqual(unsafeAllowedHosts(entries).length, 3)
  })

  it('returns an empty list when unset', () => {
    assert.deepStrictEqual(parseAllowedHosts(undefined), [])
  })
})
