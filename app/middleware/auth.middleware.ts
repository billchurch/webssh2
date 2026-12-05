// app/middleware/auth.middleware.ts
// Authentication middleware for handling basic auth

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import basicAuth from 'basic-auth'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { processAuthentication, createSessionData } from './auth-processor.js'
import { isErr } from '../utils/index.js'
import { createNamespacedDebug } from '../logger.js'
import { isBasicAuthTargetAllowed } from '../auth/basic-auth-target.js'
import { parseGetRouteTarget } from '../routes/handlers/ssh-handler.js'
import { rotateSessionForCredentials } from './session-rotation.js'

type SavableSession = Record<string, unknown> & {
  save?: (callback: (err: unknown) => void) => void
}

const debug = createNamespacedDebug('middleware:auth')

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

/**
 * Drop Basic Auth credentials an earlier request stored, and mark this
 * request so the route serves the login form instead
 */
function withholdBasicAuth(session: SavableSession | undefined, res: Response): void {
  debug('Basic Auth credentials not stored: target is not in ssh.basicAuthAllowedHosts')
  // Tells the route to serve the login form for the target
  res.locals['webssh2BasicAuthWithheld'] = true
  if (session != null) {
    Reflect.deleteProperty(session, 'sshCredentials')
    session['usedBasicAuth'] = false
  }
}

/**
 * Create authentication middleware that handles basic auth
 * @param config - Application configuration
 * @returns Express middleware handler
 */
export function createAuthMiddleware(config: Config): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const r = req as Request & { session?: Record<string, unknown> }
    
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
    
    // Create session data from auth result
    const sessionData = createSessionData(authResult.value, config)
    
    const session = r.session as SavableSession | undefined
    if (session == null) {
      next()
      return
    }

    // Skip credential repopulation if auth recently failed
    // This prevents cached Basic Auth from being re-used after SSH auth failure
    if (session['authFailed'] === true) {
      debug('Skipping credential repopulation due to recent auth failure')
      // Clear the flag so user can try again
      session['authFailed'] = undefined
      session['usedBasicAuth'] = false
      session['sshCredentials'] = undefined
      saveAndContinue(session, next)
      return
    }
    if (authResult.value.source === 'basicAuth' && !isRequestTargetAllowed(req, config)) {
      withholdBasicAuth(session, res)
      saveAndContinue(session, next)
      return
    }

    storeCredentials(req, res, next, sessionData)
  }
}

function saveAndContinue(session: SavableSession, next: NextFunction): void {
  if (typeof session.save !== 'function') {
    next()
    return
  }

  session.save((err: unknown) => {
    if (err != null) {
      debug('Session save error: %O', err)
    }
    next()
  })
}

/**
 * Store the credentials in a session with a new id, unless the session
 * already holds exactly these (a browser resends Basic Auth on every page
 * load). A session id issued before login must not carry the login.
 */
function storeCredentials(
  req: Request,
  res: Response,
  next: NextFunction,
  sessionData: Record<string, unknown>
): void {
  void rotateSessionForCredentials(req, sessionData).then((rotation) => {
    if (!rotation.ok && rotation.error === 'store-error') {
      // Never store credentials under an id issued before login
      res.status(HTTP.INTERNAL_SERVER_ERROR).send(HTTP.INTERNAL_ERROR_MESSAGE)
      return
    }
    const session = (req as unknown as { session?: SavableSession }).session
    if (session == null) {
      next()
      return
    }
    Object.assign(session, sessionData)
    saveAndContinue(session, next)
  })
}
