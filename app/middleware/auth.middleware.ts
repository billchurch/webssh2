// app/middleware/auth.middleware.ts
// Authentication middleware for handling basic auth

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import basicAuth from 'basic-auth'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import {
  basicAuthReceivedEvent,
  processAuthentication,
  type AuthResult
} from './auth-processor.js'
import { isErr } from '../utils/index.js'
import { createNamespacedDebug } from '../logger.js'
import { isBasicAuthTargetAllowed } from '../auth/basic-auth-target.js'
import { parseGetRouteTarget } from '../routes/handlers/ssh-handler.js'
import { rotateSessionForCredentials } from './session-rotation.js'
import type { AuthEvent } from '../auth/auth-session.js'
import {
  applyAuthEvent,
  authSessionFields,
  previewAuthEvent,
  readAuthState,
  refreshAuthSession,
  saveAuthSession
} from '../auth/auth-session-adapter.js'
import type {
  SocketSessionRequest,
  SocketSessionWriteDeps
} from '../socket/adapters/socket-session-write.js'

type SessionRecord = Record<string, unknown>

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
  const hostParam = req.params['host']
  const target = parseGetRouteTarget(
    req.query,
    typeof hostParam === 'string' ? hostParam : undefined,
    config
  )
  return target.ok && isBasicAuthTargetAllowed(config, target.value.host, target.value.port)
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

    void storeAuthResult(req, res, config, authResult.value).then((proceed) => {
      if (proceed) {
        next()
      }
    })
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
  await refreshAuthSession(request, sessionWriteDeps)
  const session = sessionOf(req)
  if (session === undefined) {
    return true
  }

  // After a failed SSH login, a cached Basic Auth header must not refill the
  // credentials: this request clears the failure instead, so the user can
  // try again with new ones
  if (readAuthState(session, config).failed) {
    debug('Skipping credential repopulation due to recent auth failure')
    applyAuthEvent(session, basicAuthReceivedEvent(authResult, config), config)
    await saveAuthSession(request, sessionWriteDeps)
    return true
  }

  if (authResult.source === 'basicAuth' && !isRequestTargetAllowed(req, config)) {
    debug('Basic Auth credentials not stored: target is not in ssh.basicAuthAllowedHosts')
    // Tells the route to serve the login form for the target
    res.locals['webssh2BasicAuthWithheld'] = true
    applyAuthEvent(session, { type: 'cleared' }, config)
    await saveAuthSession(request, sessionWriteDeps)
    return true
  }

  return storeCredentials(req, res, config, basicAuthReceivedEvent(authResult, config))
}

/**
 * Store the credentials in a session with a new id, unless the session
 * already holds exactly these (a browser resends Basic Auth on every page
 * load). A session id issued before login must not carry the login.
 */
async function storeCredentials(
  req: Request,
  res: Response,
  config: Config,
  event: AuthEvent
): Promise<boolean> {
  const incoming = authSessionFields(previewAuthEvent(sessionOf(req), event, config))
  const rotation = await rotateSessionForCredentials(req, incoming)
  if (!rotation.ok && rotation.error === 'store-error') {
    // Never store credentials under an id issued before login
    res.status(HTTP.INTERNAL_SERVER_ERROR).send(HTTP.INTERNAL_ERROR_MESSAGE)
    return false
  }
  const session = sessionOf(req)
  if (session === undefined) {
    return true
  }
  applyAuthEvent(session, event, config)
  await saveAuthSession(req as unknown as SocketSessionRequest, sessionWriteDeps)
  return true
}
