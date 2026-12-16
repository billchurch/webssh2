/**
 * Dev-only guard for the Vite dev server's `/ssh/socket.io` proxy.
 *
 * Vite checks the Host header (`server.allowedHosts`) on ordinary HTTP
 * requests, but its proxy forwards WebSocket upgrades without that check:
 * the `upgrade` listener hands the socket straight to the proxy. Browsers
 * apply neither CORS nor the same-origin policy to a WebSocket, so without
 * this guard any page open in the developer's browser (including one that
 * rebinds its DNS name to 127.0.0.1), and any device on the network when the
 * server runs with `--host`, could open a socket to the local WebSSH2
 * gateway through the dev server.
 *
 * The proxy's `bypass` hook runs for both HTTP and upgrade requests. It lets
 * a request through only when:
 *
 * 1. its Host is one Vite itself accepts: `localhost`, a `*.localhost` name,
 *    an IP address, or an entry of `server.allowedHosts`; and
 * 2. it does not come from another site: an Origin, when sent, must have
 *    the same host and port as the Host header. Without Origin (browsers
 *    omit it on same-origin GETs, such as Socket.IO's long-polling), a
 *    `Sec-Fetch-Site` header, when sent, must say `same-origin`. Browsers
 *    send `Sec-Fetch-*` only to secure origins (localhost, https), so a
 *    page on `http://<address>:3000` sends neither. This mirrors the
 *    gateway's own handshake rule (app/security/socket-origin.ts).
 *
 * A cross-site browser request always carries Origin on a WebSocket and on
 * a CORS fetch; one without Origin (an `<img>`) can't read the response.
 *
 * Clients that are not browsers send what they like, so this keeps other
 * web pages out; it is not access control against a device on the network.
 * For that, keep the dev server on loopback (see docs/development/SETUP.md).
 *
 * With `--host <name>`, Vite accepts that name but this guard does not: add
 * the name to `allowedHosts` in vite.config.js.
 */

import { isIP } from 'node:net'

/** The lower-cased hostname of a Host header, without IPv6 brackets, or null. */
export function hostnameOf(hostHeader) {
  if (typeof hostHeader !== 'string' || hostHeader === '') {
    return null
  }
  let url
  try {
    url = new URL(`http://${hostHeader}`)
  } catch {
    return null
  }
  // A Host header is host[:port] only; anything else parsed into the URL
  // (userinfo, a path) means it was not one.
  if (url.host !== hostHeader.toLowerCase()) {
    return null
  }
  return url.hostname.replace(/^\[(.*)\]$/, '$1')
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

function headerValue(value) {
  return Array.isArray(value) ? value[0] : value
}

/** Whether `origin` is an http(s) origin with the same host and port as `hostHeader`. */
function isSameOrigin(origin, hostHeader) {
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false
  }
  return url.origin === origin && url.host === hostHeader.toLowerCase()
}

/**
 * Whether a request to the dev proxy may pass: an accepted Host and no sign
 * that another site sent it.
 * `headers` are Node's lower-cased request headers.
 */
export function isDevProxyRequestAllowed(headers, allowedHosts = []) {
  const host = headerValue(headers.host)
  if (!isAllowedHostname(hostnameOf(host), allowedHosts)) {
    return false
  }
  const origin = headerValue(headers.origin)
  if (origin !== undefined) {
    return isSameOrigin(origin, host)
  }
  const secFetchSite = headerValue(headers['sec-fetch-site'])
  return secFetchSite === undefined || secFetchSite === 'same-origin'
}

/**
 * A Vite proxy `bypass` function: `false` (Vite answers 404) for a request
 * the guard refuses, `undefined` to proxy it.
 */
export function createDevProxyBypass(allowedHosts = []) {
  return (req) =>
    isDevProxyRequestAllowed(req.headers, allowedHosts) ? undefined : false
}
