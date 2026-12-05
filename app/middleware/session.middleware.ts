// app/middleware/session.middleware.ts
// Session management middleware

import type { IncomingMessage } from 'node:http'
import type { NextFunction, Request, RequestHandler, Response } from 'express'
import session from 'express-session'
import { DEFAULTS } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { isTrustProxyEnabled } from '../config/trust-proxy.js'
import { createEphemeralSessionStore } from './ephemeral-session-store.js'
import { createNamespacedDebug } from '../logger.js'
import {
  countCookie,
  planCookieExpiries,
  requiresSecureCookie,
  stripCookie
} from '../security/session-cookie-guard.js'

const debug = createNamespacedDebug('middleware:session')

/** A long-past date: a Set-Cookie with it deletes the cookie. */
const EXPIRED = new Date(0)

/** The parts of an Express response the guard uses, when it has one. */
interface CookieResponse {
  readonly headersSent: boolean
  cookie: (name: string, value: string, options: session.CookieOptions) => unknown
}

function isCookieResponse(res: unknown): res is CookieResponse {
  return (
    typeof res === 'object' &&
    res !== null &&
    'cookie' in res &&
    typeof (res as { cookie?: unknown }).cookie === 'function' &&
    (res as { headersSent?: unknown }).headersSent === false
  )
}

function requestHostname(req: IncomingMessage): string {
  const hostname = (req as IncomingMessage & { hostname?: unknown }).hostname
  return typeof hostname === 'string' ? hostname : ''
}

/**
 * Ask the browser to drop the copies of the session cookie that another
 * page could have planted, within a small header budget
 * (planCookieExpiries). The gateway's own cookie (host-only, Path=/) is not
 * touched here; express-session replaces it when the session is saved. A
 * copy left out still never gets used: every request carrying two copies
 * uses neither.
 */
function expirePlantedCopies(req: IncomingMessage, res: CookieResponse, name: string): void {
  const base: session.CookieOptions = {
    expires: EXPIRED,
    httpOnly: true,
    ...(requiresSecureCookie(name) ? { secure: true } : {})
  }
  for (const expiry of planCookieExpiries(name, requestHostname(req))) {
    try {
      res.cookie(name, '', { ...base, ...expiry })
    } catch (error) {
      // Best effort: the request already ignores every copy
      debug('Could not expire a planted session cookie copy: %O', error)
    }
  }
}

/**
 * Use no session cookie at all when the request carries the session cookie
 * more than once (app/security/session-cookie-guard.ts): the request gets a
 * new, empty session instead of one another page chose.
 * @param req - an Express request, or the raw handshake request of a socket
 */
export function guardDuplicateSessionCookies(
  req: IncomingMessage,
  res: unknown,
  name: string
): void {
  const header = req.headers.cookie
  if (countCookie(header, name) < 2 || header === undefined) {
    return
  }
  debug('Request carries the session cookie more than once; ignoring all copies')
  const stripped = stripCookie(header, name)
  if (stripped === undefined) {
    Reflect.deleteProperty(req.headers, 'cookie')
  } else {
    req.headers.cookie = stripped
  }
  if (isCookieResponse(res)) {
    expirePlantedCopies(req, res, name)
  }
}

/**
 * Create session management middleware
 * @param config - Application configuration
 * @param store - Session store (defaults to a new in-memory store)
 * @returns Express session middleware
 */
export function createSessionMiddleware(
  config: Config,
  store: session.Store = createEphemeralSessionStore()
): RequestHandler {
  // Explicit SameSite (#580). Lax still sends the cookie on the top-level
  // navigation that follows a portal's credential POST, and matches what
  // browsers already apply when the attribute is missing.
  const cookie: session.CookieOptions = {
    // Bound the session lifetime; the store drops entries once it passes.
    maxAge: config.session.sessionTimeout ?? DEFAULTS.SESSION_TIMEOUT_MS,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
  }
  // Behind a trusted TLS-terminating proxy, mark the cookie Secure on
  // requests Express sees as HTTPS. Left unset otherwise so direct
  // deployments keep their current cookie attributes.
  if (isTrustProxyEnabled(config.http.trustProxy)) {
    cookie.secure = 'auto'
  }
  // A __Host- or __Secure- name is dropped by browsers without Secure
  if (requiresSecureCookie(config.session.name)) {
    cookie.secure = true
  }

  const name = config.session.name
  const sessionHandler = session({
    secret: config.session.secret,
    resave: false,
    // Only persist sessions a route has written to; requests that never touch
    // the session must not allocate a store entry or set a cookie.
    saveUninitialized: false,
    name,
    cookie,
    store,
  })

  return (req: Request, res: Response, next: NextFunction): void => {
    guardDuplicateSessionCookies(req, res, name)
    sessionHandler(req, res, next)
  }
}
