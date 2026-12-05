// app/security/session-cookie-guard.ts
// Pure helpers for the session cookie guard (app/middleware/session.middleware.ts).
//
// A browser sends every cookie whose name, domain and path match a request,
// so a page on another port of the gateway's host, or on a sibling
// subdomain, can add a second session cookie next to the gateway's own: one
// with a longer Path (sent first) or a Domain attribute. The cookie parser
// keeps the first value of a name, so the gateway would use the planted
// session. When the Cookie header holds the session cookie more than once,
// the gateway uses none of them: it cannot tell which one it set. It also
// asks the browser to drop the copies it can guess, within a small header
// budget; a copy it cannot reach still never gets used.

/** Cookie name prefixes that browsers only accept with Secure (RFC 6265bis). */
const HOST_PREFIX = '__Host-'
const SECURE_PREFIX = '__Secure-'

/** Most parent domains tried. */
const MAX_EXPIRY_DOMAINS = 4

/**
 * Set-Cookie bytes one response may spend on expiring planted copies.
 * Proxies commonly allow 4 KB for all response headers (nginx's default
 * proxy_buffer_size); the page's own headers need the rest.
 */
export const EXPIRY_HEADER_BUDGET_BYTES = 2048

/**
 * The Paths of the gateway's own routes, most likely first: where another
 * page would put a copy so that it is sent before the gateway's cookie
 * (Path=/). Never derived from the request, whose path can be long.
 */
export const GATEWAY_COOKIE_PATHS: readonly string[] = [
  '/ssh',
  '/ssh/',
  '/ssh/socket.io',
  '/ssh/socket.io/',
  '/ssh/host',
  '/ssh/host/',
  '/telnet',
  '/telnet/',
  '/telnet/socket.io',
  '/telnet/socket.io/',
  '/telnet/host',
  '/telnet/host/'
]

/** One DNS label, as a Set-Cookie Domain may hold it. */
const DOMAIN_LABEL_PATTERN = /^[a-z\d-]{1,63}$/

/** Fixed part of an expiring Set-Cookie line, as Express writes it. */
const EXPIRY_LINE_OVERHEAD =
  'Set-Cookie: =; Path=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure\r\n'.length
const DOMAIN_ATTRIBUTE_OVERHEAD = '; Domain='.length

/** One `name=value` pair of a Cookie header, as sent. */
interface CookiePair {
  readonly name: string
  readonly raw: string
}

/** One copy to expire: a Path, and a Domain for a copy set on a parent domain. */
export interface CookieExpiry {
  readonly path: string
  readonly domain?: string
}

function splitCookieHeader(header: string): CookiePair[] {
  return header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((raw) => {
      const eq = raw.indexOf('=')
      return { name: (eq === -1 ? raw : raw.slice(0, eq)).trim(), raw }
    })
}

/**
 * How many times a cookie name appears in a Cookie header. Cookie names are
 * case-sensitive and compared as sent, as the cookie parser does.
 * @pure
 */
export function countCookie(header: string | undefined, name: string): number {
  if (header === undefined || header === '') {
    return 0
  }
  return splitCookieHeader(header).filter((pair) => pair.name === name).length
}

/**
 * The Cookie header without any pair of the given name; undefined when
 * nothing else is left.
 * @pure
 */
export function stripCookie(header: string, name: string): string | undefined {
  const kept = splitCookieHeader(header)
    .filter((pair) => pair.name !== name)
    .map((pair) => pair.raw)
  return kept.length === 0 ? undefined : kept.join('; ')
}

function isCookieDomain(host: string): boolean {
  return host.split('.').every((label) =>
    DOMAIN_LABEL_PATTERN.test(label) && !label.startsWith('-') && !label.endsWith('-'))
}

/**
 * The parent domains a sibling host could have set a Domain cookie on, for
 * `hostname` (`a.b.example.com` gives `a.b.example.com`, `b.example.com`,
 * `example.com`). None for an IP address, a single-label name or a name a
 * Set-Cookie Domain cannot carry. Browsers ignore a Domain that is a public
 * suffix, so trying one does no harm.
 * @pure
 */
export function candidateCookieDomains(hostname: string): string[] {
  const host = hostname.toLowerCase()
  const isIpLiteral = host.includes(':') || /^[\d.]+$/.test(host)
  if (host === '' || isIpLiteral || !isCookieDomain(host)) {
    return []
  }
  const labels = host.split('.')
  const domains: string[] = []
  for (let i = 0; i <= labels.length - 2; i++) {
    domains.push(labels.slice(i).join('.'))
  }
  return domains.slice(0, MAX_EXPIRY_DOMAINS)
}

/**
 * Bytes one expiring Set-Cookie line takes (an upper bound).
 * @pure
 */
export function expiryHeaderBytes(name: string, expiry: CookieExpiry): number {
  const domain = expiry.domain === undefined ? 0 : DOMAIN_ATTRIBUTE_OVERHEAD + expiry.domain.length
  return EXPIRY_LINE_OVERHEAD + name.length + expiry.path.length + domain
}

/**
 * The copies to expire, most likely first, within EXPIRY_HEADER_BUDGET_BYTES:
 * host-only copies on the gateway's paths, then parent-domain copies on `/`,
 * then parent-domain copies on the gateway's paths. The rest are dropped.
 * @pure
 */
export function planCookieExpiries(name: string, hostname: string): CookieExpiry[] {
  const domains = candidateCookieDomains(hostname)
  const ordered: CookieExpiry[] = [
    ...GATEWAY_COOKIE_PATHS.map((path) => ({ path })),
    ...domains.map((domain) => ({ path: '/', domain })),
    ...domains.flatMap((domain) => GATEWAY_COOKIE_PATHS.map((path) => ({ path, domain })))
  ]
  const planned: CookieExpiry[] = []
  let spent = 0
  for (const expiry of ordered) {
    const bytes = expiryHeaderBytes(name, expiry)
    if (spent + bytes > EXPIRY_HEADER_BUDGET_BYTES) {
      break
    }
    spent += bytes
    planned.push(expiry)
  }
  return planned
}

/**
 * True for a cookie name a browser accepts only with the Secure attribute
 * (`__Host-` or `__Secure-` prefix).
 * @pure
 */
export function requiresSecureCookie(name: string): boolean {
  return name.startsWith(HOST_PREFIX) || name.startsWith(SECURE_PREFIX)
}

/**
 * True for a `__Host-` cookie name: Secure, Path=/ and no Domain, so no
 * other host can set or overwrite it.
 * @pure
 */
export function isHostPrefixedCookie(name: string): boolean {
  return name.startsWith(HOST_PREFIX)
}
