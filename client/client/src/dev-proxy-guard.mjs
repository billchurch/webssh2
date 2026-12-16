/**
 * Dev-only guard for the Vite dev server's `/ssh/socket.io` proxy.
 *
 * Vite checks the Host header (`server.allowedHosts`) on ordinary HTTP
 * requests, but its proxy forwards WebSocket upgrades without that check:
 * the `upgrade` listener hands the socket straight to the proxy. Browsers
 * apply neither CORS nor the same-origin policy to a WebSocket. Without
 * this guard, any page open in the developer's browser, including one that
 * rebinds its DNS name to this machine, could open a socket to the local
 * WebSSH2 gateway through the dev server.
 *
 * What it defends against: other web pages in the developer's browser.
 * What it does not: other programs. A client that is not a browser sets
 * any Host and Origin it likes, so the guard is no access control against
 * a device on the network when the dev server runs with `--host`. Keep the
 * dev server on loopback for that (see docs/development/SETUP.md).
 *
 * The proxy's `bypass` hook runs for HTTP requests and WebSocket upgrades.
 * A request passes only when:
 *
 * 1. its Host is one Vite accepts: `localhost`, a `*.localhost` name, an IP
 *    address, or an entry of Vite's resolved `server.allowedHosts`;
 * 2. every header the guard reads has a single value;
 * 3. its Origin, when sent, is the dev server's own origin (scheme, host
 *    and port). A WebSocket upgrade must send Origin: browsers always do;
 * 4. without Origin (browsers omit it on same-origin GETs, such as
 *    Socket.IO's long-polling), any `Sec-Fetch-*` header means a browser,
 *    which must then say `Sec-Fetch-Site: same-origin`, as the gateway's
 *    own check does (app/security/socket-origin.ts).
 *
 * A browser sends `Sec-Fetch-*` only when the request's destination is
 * potentially trustworthy (loopback, https). With `--host` on a plain-http
 * address, a foreign page's no-cors GET (an `<img>`) carries neither Origin
 * nor `Sec-Fetch-*`, so it passes here and at the gateway. It can't read
 * the response, and Socket.IO's POSTs and upgrades carry Origin.
 */

import { isIP } from 'node:net'

/** Characters a Host header (host[:port]) never contains. */
const NOT_A_HOST = /[\s/\\@?#]/

/**
 * A header's only value, or undefined when it is absent. Repeated values
 * (an array, or a comma-joined string, which fails the checks after) are
 * returned as null so the caller refuses them.
 */
export function singleHeader(value) {
  if (Array.isArray(value)) {
    return value.length === 1 ? value[0] : null
  }
  return value
}

/** The parsed `http://<Host>` URL of a Host header, or null. */
function hostUrl(hostHeader, protocol = 'http:') {
  if (typeof hostHeader !== 'string' || hostHeader === '') {
    return null
  }
  if (NOT_A_HOST.test(hostHeader)) {
    return null
  }
  try {
    return new URL(`${protocol}//${hostHeader}`)
  } catch {
    return null
  }
}

/** The lower-cased hostname of a Host header, without IPv6 brackets, or null. */
export function hostnameOf(hostHeader) {
  const url = hostUrl(hostHeader)
  return url === null ? null : url.hostname.replace(/^\[(.*)\]$/, '$1')
}

/**
 * Whether Vite's host check would accept this hostname: `localhost`,
 * `*.localhost`, an IP address, or an `allowedHosts` entry (`.example.com`
 * also matches its subdomains, as in Vite).
 */
export function isAllowedHostname(hostname, allowedHosts = []) {
  if (hostname === null) {
    return false
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return true
  }
  if (isIP(hostname) !== 0) {
    return true
  }
  return allowedHosts.some((entry) => {
    const allowed = entry.toLowerCase()
    if (allowed.startsWith('.')) {
      return hostname === allowed.slice(1) || hostname.endsWith(allowed)
    }
    return hostname === allowed
  })
}

/** The canonical origin of an Origin header that is a bare http(s) origin, or null. */
function canonicalOrigin(origin) {
  if (origin.endsWith('/')) {
    return null
  }
  let url
  try {
    url = new URL(origin)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null
  }
  const bare =
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === ''
  return bare ? url.origin : null
}

/** Whether `origin` is the dev server's own origin, given its Host and scheme. */
function isOwnOrigin(origin, hostHeader, protocol) {
  const own = hostUrl(hostHeader, protocol)
  const presented = canonicalOrigin(origin)
  return own !== null && presented !== null && presented === own.origin
}

function hasFetchMetadata(headers) {
  return Object.keys(headers).some((name) => name.startsWith('sec-fetch-'))
}

/**
 * Whether a request to the dev proxy may pass: an accepted Host and no sign
 * that another site sent it.
 *
 * `request.headers` are Node's lower-cased request headers; `upgrade` says
 * whether it is a WebSocket upgrade; `protocol` is the dev server's scheme
 * (`http:` unless it serves TLS itself).
 */
export function isDevProxyRequestAllowed(request, allowedHosts = []) {
  const { headers, upgrade = false, protocol = 'http:' } = request
  const host = singleHeader(headers.host)
  const origin = singleHeader(headers.origin)
  const secFetchSite = singleHeader(headers['sec-fetch-site'])
  if (host === null || origin === null || secFetchSite === null) {
    return false
  }
  if (!isAllowedHostname(hostnameOf(host), allowedHosts)) {
    return false
  }
  if (origin !== undefined) {
    return isOwnOrigin(origin, host, protocol)
  }
  if (upgrade) {
    return false
  }
  if (secFetchSite === undefined) {
    return !hasFetchMetadata(headers)
  }
  return secFetchSite.trim().toLowerCase() === 'same-origin'
}

/**
 * A Vite proxy `bypass` function: `false` (Vite answers 404) for a request
 * the guard refuses, `undefined` to proxy it. `getAllowedHosts` returns
 * Vite's resolved `server.allowedHosts` at request time, so names Vite adds
 * itself (`--host <name>`) count too.
 *
 * Vite calls `bypass(req, res, options)` for HTTP and `bypass(req,
 * undefined, options)` for a WebSocket upgrade.
 */
export function createDevProxyBypass(getAllowedHosts = () => []) {
  return (req, res) => {
    const allowedHosts = getAllowedHosts()
    const request = {
      headers: req.headers,
      upgrade: res === undefined || req.headers.upgrade !== undefined,
      protocol: req.socket?.encrypted === true ? 'https:' : 'http:'
    }
    const hosts = Array.isArray(allowedHosts) ? allowedHosts : []
    return isDevProxyRequestAllowed(request, hosts) ? undefined : false
  }
}

/**
 * Extra dev-server host names from a comma-separated environment value
 * (`WEBSSH2_DEV_ALLOWED_HOSTS`), so no one has to edit vite.config.js.
 * Entries follow Vite's `server.allowedHosts` syntax (`.example.com` for
 * subdomains). `true`, `*` and empty entries are dropped: this list never
 * turns the host check off.
 */
export function parseAllowedHosts(value) {
  if (typeof value !== 'string') {
    return []
  }
  return value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(
      (entry) =>
        entry !== '' &&
        entry !== 'true' &&
        !entry.includes('*') &&
        !NOT_A_HOST.test(entry)
    )
}
