// app/middleware/auth.middleware.ts
// Authentication middleware for handling basic auth

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import basicAuth from 'basic-auth'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import {
  basicAuthReceivedEvent,
  isConfiguredSshTarget,
  processAuthentication,
  type AuthResult
} from './auth-processor.js'
import { isErr } from '../utils/index.js'
import { createNamespacedDebug } from '../logger.js'
import { isBasicAuthTargetAllowed } from '../auth/basic-auth-target.js'
import { parseGetRouteTarget } from '../routes/handlers/ssh-handler.js'
import { storeLoginInSession } from './session-rotation.js'
import { mayRequestChangeSession } from './request-guards.middleware.js'
import { applyAuthEvent, readAuthState } from '../auth/auth-session-adapter.js'
import type { AuthState } from '../auth/auth-session.js'
import type { SshTarget } from '../validation/ssh-target.js'
import {
  reloadRequestSession,
  saveRequestSession,
  type SocketSessionRequest,
  type SocketSessionWriteDeps
} from '../socket/adapters/socket-session-write.js'

type SessionRecord = Record<string, unknown>

/**
 * How this request's Basic Auth was withheld, for the route: 'cleared' when
 * the session's login was cleared (a same-origin or user request), 'kept'
 * when the session was left as it was (a cross-site request, #721). Either
 * way the route serves the login form for the target.
 */
export type BasicAuthWithheld = 'cleared' | 'kept'

const markWithheld = (res: Response, how: BasicAuthWithheld): void => {
  res.locals['webssh2BasicAuthWithheld'] = how
}

/**
 * How the auth middleware withheld this request's Basic Auth, or null
 * when it did not
 */
export function readBasicAuthWithheld(res: Response): BasicAuthWithheld | null {
  const value: unknown = res.locals['webssh2BasicAuthWithheld']
  return value === 'cleared' || value === 'kept' ? value : null
}

const debug = createNamespacedDebug('middleware:auth')

const sessionWriteDeps: SocketSessionWriteDeps = {
  onError: (stage, error) => {
    if (stage === 'missing') {
      // A session the store does not hold yet: this request's copy is current
      return
    }
    debug('Session %s error: %O', stage, error)
  }
}

/**
 * Check if the request's GET /ssh/host target (URL host or ssh.host, and
 * ?port) may receive Basic Auth credentials. A browser resends cached Basic
 * Auth on any navigation here, a third-party link included, so this is
 * decided before the credentials reach the session. An invalid target is not
 * allowed; the route answers it with 400.
 */
function isRequestTargetAllowed(req: Request, config: Config): boolean {
  const target = requestTarget(req, config)
  return target !== null && isBasicAuthTargetAllowed(config, target.host, target.port)
}

/** The request's GET /ssh/host target (URL host or ssh.host, and ?port), or null when invalid */
function requestTarget(req: Request, config: Config): SshTarget | null {
  const hostParam = req.params['host']
  const target = parseGetRouteTarget(
    req.query,
    typeof hostParam === 'string' ? hostParam : undefined,
    config
  )
  return target.ok ? target.value : null
}

/**
 * Would storing this request's auth change what the session holds in a way
 * a link from another site must not (#721)? True when it would:
 * - clear a recorded login failure;
 * - store Basic Auth for a target it may not reach (which clears the login),
 *   or replace a POST login with it: another site's link may retarget only
 *   a Basic Auth login;
 * - store the server-configured user.* credentials for a target other than
 *   ssh.host/ssh.port (the route refuses it), or in place of the user's own
 *   login.
 */
function wouldEndSessionLogin(
  req: Request,
  config: Config,
  state: AuthState,
  authResult: AuthResult
): boolean {
  if (state.failed) {
    return true
  }
  const target = requestTarget(req, config)
  if (target === null) {
    return true
  }
  if (authResult.source === 'basicAuth') {
    return (
      !isBasicAuthTargetAllowed(config, target.host, target.port) ||
      state.login?.method === 'post'
    )
  }
  return (
    state.login?.source === 'client' ||
    !isConfiguredSshTarget(config, target.host, target.port)
  )
}

const sessionOf = (req: Request): SessionRecord | undefined =>
  (req as unknown as SocketSessionRequest).session

/**
 * Create authentication middleware that handles basic auth
 * @param config - Application configuration
 * @returns Express middleware handler
 */
export function createAuthMiddleware(config: Config): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Extract basic auth credentials from request
    const credentials = basicAuth(req) as { name?: string; pass?: string } | undefined

    // Process authentication using pure function
    const authResult = processAuthentication(config, credentials)

    if (isErr(authResult)) {
      // Authentication failed
      res.setHeader(HTTP.AUTHENTICATE, HTTP.REALM)
      res.status(authResult.error.code).send(authResult.error.message)
      return
    }

    if (sessionOf(req) === undefined) {
      next()
      return
    }

    storeAuthResult(req, res, config, authResult.value).then(
      (proceed) => {
        if (proceed) {
          next()
        }
      },
      (error: unknown) => {
        next(error)
      }
    )
  }
}

/**
 * Reload the session, apply this request's Basic Auth to it, save it. The
 * reload picks up a socket's write made since the request arrived (an SSH
 * login that failed), so the save can't bring back credentials it cleared.
 * @returns false when the request was answered here
 */
async function storeAuthResult(
  req: Request,
  res: Response,
  config: Config,
  authResult: AuthResult
): Promise<boolean> {
  const request = req as unknown as SocketSessionRequest
  // Express-session loaded the session when the request arrived; a socket
  // may have written since. A session the store does not hold yet (a new
  // one) is kept as it is. If the store can't be read, the request's copy
  // may predate a failed SSH login, so nothing is decided on it.
  const reload = { storeFailed: false }
  await reloadRequestSession(request, {
    onError: (stage, error) => {
      reload.storeFailed = stage === 'reload'
      sessionWriteDeps.onError(stage, error)
    }
  })
  if (reload.storeFailed) {
    res.status(HTTP.INTERNAL_SERVER_ERROR).send(HTTP.INTERNAL_ERROR_MESSAGE)
    return false
  }
  const session = sessionOf(req)
  if (session === undefined) {
    return true
  }

  const state = readAuthState(session, config)
  // A browser resends cached Basic Auth on any navigation, a link on another
  // site included. Such a request gets the login form, and the session is
  // left as it was (#721); the page's socket declines its stored login.
  if (!mayRequestChangeSession(req) && wouldEndSessionLogin(req, config, state, authResult)) {
    debug('Cross-site request: the session is left as it was, the login form is served')
    markWithheld(res, 'kept')
    return true
  }

  // After a failed SSH login, a cached Basic Auth header must not refill the
  // credentials: this request clears the failure instead, so the user can
  // try again with new ones
  if (state.failed) {
    debug('Skipping credential repopulation due to recent auth failure')
    applyAuthEvent(session, basicAuthReceivedEvent(authResult, config), config)
    await saveRequestSession(request, sessionWriteDeps)
    return true
  }

  if (authResult.source === 'basicAuth' && !isRequestTargetAllowed(req, config)) {
    debug('Basic Auth credentials not stored: target is not in ssh.basicAuthAllowedHosts')
    // Tells the route to serve the login form for the target
    markWithheld(res, 'cleared')
    applyAuthEvent(session, { type: 'cleared' }, config)
    await saveRequestSession(request, sessionWriteDeps)
    return true
  }

  // A browser resends Basic Auth on every page load: the session keeps its
  // id when it already holds exactly these credentials
  if (!(await storeLoginInSession(req, basicAuthReceivedEvent(authResult, config), config))) {
    // Never store credentials under an id issued before login
    res.status(HTTP.INTERNAL_SERVER_ERROR).send(HTTP.INTERNAL_ERROR_MESSAGE)
    return false
  }
  await saveRequestSession(request, sessionWriteDeps)
  return true
}
