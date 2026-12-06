// app/middleware/request-guards.middleware.ts
// Express adapters for two request checks on GET routes:
// - the URL credential check of the page routes (app/security/url-credentials.ts)
// - the same-origin check of the logout routes, and of the page routes'
//   session writes (app/security/same-origin-request.ts)

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { createAppStructuredLogger, createNamespacedDebug } from '../logger.js'
import type { StructuredLogger } from '../logging/structured-logger.js'
import {
  findUrlCredentialParams,
  rawQueryOf,
  URL_CREDENTIALS_REFUSED_MESSAGE
} from '../security/url-credentials.js'
import { evaluateSameOriginRequest } from '../security/same-origin-request.js'

const debug = createNamespacedDebug('middleware:request-guards')

/** Longest value of a header written to a log entry. */
const MAX_LOGGED_HEADER_LENGTH = 200

export interface RequestGuardDeps {
  readonly logger?: StructuredLogger
}

const headerString = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

const loggedHeader = (value: string | undefined): string | null =>
  value === undefined ? null : value.slice(0, MAX_LOGGED_HEADER_LENGTH)

const clientIpOf = (req: Request): string | undefined => {
  if (typeof req.ip === 'string' && req.ip !== '') {
    return req.ip
  }
  return req.socket.remoteAddress
}

// The route without its query string: the query may hold the very secret
// that was refused, so it is never logged
const routeOf = (req: Request): string => req.originalUrl.split('?')[0] ?? ''

function logBlock(
  logger: StructuredLogger,
  req: Request,
  message: string,
  reason: string,
  data: Record<string, unknown>
): void {
  const clientIp = clientIpOf(req)
  const result = logger.warn({
    event: 'policy_block',
    message,
    context: {
      subsystem: 'security',
      status: 'failure',
      reason,
      ...(clientIp === undefined ? {} : { clientIp })
    },
    data: { route: routeOf(req), ...data }
  })
  if (!result.ok) {
    debug('Failed to emit policy_block log: %O', result.error)
  }
}

/**
 * Refuse a page request whose query string carries a password, private key
 * or passphrase, with 400 and a message that says what to do instead.
 * Mount it before anything that stores credentials.
 */
export function createUrlCredentialGuard(
  config: Config,
  deps: RequestGuardDeps = {}
): RequestHandler {
  const logger = deps.logger ?? createAppStructuredLogger({ config })
  return (req: Request, res: Response, next: NextFunction): void => {
    const found = findUrlCredentialParams(rawQueryOf(req.originalUrl))
    if (found.length === 0) {
      next()
      return
    }
    // Parameter names only, never their values
    logBlock(logger, req, 'Credentials in the URL refused', 'url_credentials', {
      params: found
    })
    res.setHeader('Cache-Control', 'no-store')
    res.status(HTTP.BAD_REQUEST).json({ error: URL_CREDENTIALS_REFUSED_MESSAGE })
  }
}

/**
 * Let a state-changing GET run only for the gateway's own pages or a URL the
 * user opened; refuse it with 403 when another site sent it.
 */
export function createSameOriginGuard(
  config: Config,
  deps: RequestGuardDeps = {}
): RequestHandler {
  const logger = deps.logger ?? createAppStructuredLogger({ config })
  return (req: Request, res: Response, next: NextFunction): void => {
    const secFetchSite = headerString(req.headers['sec-fetch-site'])
    const origin = headerString(req.headers.origin)
    const decision = evaluateSameOriginRequest({ secFetchSite, origin })
    if (decision.ok) {
      next()
      return
    }
    logBlock(logger, req, 'Cross-site request refused', `same_origin_${decision.error}`, {
      origin: loggedHeader(origin),
      secFetchSite: loggedHeader(secFetchSite),
      step: decision.error
    })
    res.status(HTTP.FORBIDDEN).json({ error: HTTP.FORBIDDEN_MESSAGE })
  }
}

/**
 * May this GET change the session (its login, recorded login failure or
 * env vars)? The same rule as the
 * logout routes (createSameOriginGuard): yes for the gateway's own pages, a
 * URL the user opened, and clients that send no Fetch Metadata; no when
 * the browser says another site sent it. The page routes still answer such
 * a request; they only leave the session as it is (#721).
 */
export function mayRequestChangeSession(req: Request): boolean {
  return evaluateSameOriginRequest({
    secFetchSite: headerString(req.headers['sec-fetch-site']),
    origin: headerString(req.headers.origin)
  }).ok
}
