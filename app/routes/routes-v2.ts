// app/routes/routes-v2.ts
// Refactored routes using pure handlers and adapters

import express, { type Router, type Request, type Response } from 'express'
import basicAuth from 'basic-auth'
import handleConnection from '../connectionHandler.js'
import { createNamespacedDebug, logCspViolation } from '../logger.js'
import { createAuthMiddleware, createPostOriginGuards } from '../middleware/index.js'
import { rotateSessionForCredentials } from '../middleware/session-rotation.js'
import {
  createSameOriginGuard,
  createUrlCredentialGuard
} from '../middleware/request-guards.middleware.js'
import {
  processAuthParameters,
  type AuthSession,
  type HeaderOverride
} from '../auth/auth-utils.js'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { evaluateAuthMethodPolicy } from '../auth/auth-method-policy.js'
import {
  CONFIG_CREDENTIALS_TARGET_ERROR,
  isConfigCredentialSource,
  isConfiguredSshTarget
} from '../middleware/auth-processor.js'

// Import pure handlers
import {
  parseSessionCredentials,
  parseGetRouteTarget,
  processPostAuthRequest,
  createAuthSessionUpdates,
  processReauthRequest,
  processClearCredentialsRequest,
  hasOnlyConfiguredTargetFields,
  sanitizeCredentialsForLogging
} from './handlers/ssh-handler.js'
import type { SshTarget } from '../validation/ssh-target.js'
import { isGatewayOrUserNavigation } from '../security/same-origin-request.js'
import { createSshConfigResponse } from './handlers/ssh-config-handler.js'
import { registerCspReportRoute } from './handlers/csp-report-handler.js'

// Import adapters
import {
  createRouteHandler,
  asyncRouteHandler,
  createErrorHandler,
  extractRouteRequest,
  applyRouteResponse
} from './adapters/express-adapter.js'

const debug = createNamespacedDebug('routes:v2')

type ExpressRequest = Request & {
  session: AuthSession & Record<string, unknown>
  sessionID: string
}

const headerValue = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

/** Log an invalid sshterm that was replaced by config.ssh.term */
const logInvalidTerm = (): void => {
  debug('Ignoring invalid sshterm, using config.ssh.term')
}

function updateSessionCredentials(
  session: AuthSession & Record<string, unknown>,
  connection: SshTarget
): void {
  const existing = session.sshCredentials
  if (existing == null) {
    return
  }

  session.sshCredentials = {
    ...existing,
    host: connection.host,
    port: connection.port,
    term: connection.term
  }
  debug('Updated session credentials with host/port/term from URL')
}

interface ServeClientOptions {
  /** Host from the URL; locks the page to that host and port */
  readonly hostOverride: string | undefined
  /** false opens the login form instead of connecting on load */
  readonly autoConnect?: false
  /** This request's header override (never stored, ADR 0007) */
  readonly headerOverride?: HeaderOverride | undefined
}

/**
 * Serve the client page for a GET /ssh/host target. A host in the URL locks
 * the page to that host and port.
 */
async function serveSshClient(
  req: ExpressRequest,
  res: Response,
  target: SshTarget,
  options: ServeClientOptions
): Promise<void> {
  const { hostOverride, autoConnect, headerOverride } = options
  // 'host-locked' means the host/port are fixed from the URL and cannot be changed
  const isHostLocked = hostOverride !== undefined && hostOverride !== ''
  const connectionOptions = isHostLocked
    ? {
        host: target.host,
        connectionMode: 'host-locked' as const,
        lockedHost: target.host,
        lockedPort: target.port,
        headerOverride
      }
    : {
        host: target.host,
        connectionMode: 'full' as const,
        headerOverride
      }

  await handleConnection(
    req,
    res,
    autoConnect === undefined ? connectionOptions : { ...connectionOptions, autoConnect }
  )
}

/**
 * Serve the page without credentials, so it opens the login form with the
 * host prefilled. Used when the auth middleware withheld the request's Basic
 * Auth credentials because the target is not allowed for them.
 */
async function serveLoginForTarget(
  req: ExpressRequest,
  res: Response,
  config: Config,
  hostOverride: string | undefined
): Promise<void> {
  const routeRequest = extractRouteRequest(req)
  const connectionResult = parseGetRouteTarget(
    routeRequest.query,
    hostOverride,
    config,
    { onInvalidTerm: logInvalidTerm }
  )
  if (!connectionResult.ok) {
    applyRouteResponse({
      status: HTTP.BAD_REQUEST,
      data: { error: connectionResult.error.message }
    }, res)
    return
  }

  // No credentials kept: env is ignored and cleared (#586)
  const { headerOverride } = processAuthParameters(routeRequest.query, req.session)
  await serveSshClient(req, res, connectionResult.value, {
    hostOverride,
    autoConnect: false,
    headerOverride
  })
}

/**
 * Internal helper to handle SSH GET route logic.
 * Note: SSH validation is now performed via WebSocket after client loads.
 * This allows the client to display rich error modals with algorithm debug info.
 */
async function handleSshGetRoute(
  req: Request,
  res: Response,
  config: Config,
  hostOverride?: string
): Promise<void> {
  const expressReq = req as unknown as ExpressRequest
  // Set by the auth middleware when it did not store this request's Basic
  // Auth credentials because the target is not allowed for them
  if (res.locals['webssh2BasicAuthWithheld'] === true) {
    await serveLoginForTarget(expressReq, res, config, hostOverride)
    return
  }
  const routeRequest = extractRouteRequest(expressReq)

  const credentialResult = parseSessionCredentials(routeRequest.session.sshCredentials)
  if (!credentialResult.ok) {
    applyRouteResponse({
      status: HTTP.UNAUTHORIZED,
      headers: { [HTTP.AUTHENTICATE]: HTTP.REALM },
      data: { error: credentialResult.error.message }
    }, res)
    return
  }

  const policyResult = evaluateAuthMethodPolicy(config.ssh.allowedAuthMethods, {
    password: credentialResult.value.password,
    privateKey: credentialResult.value.privateKey
  })

  if (!policyResult.ok) {
    debug('Blocking SSH GET due to disallowed auth method: %s', policyResult.error.method)
    applyRouteResponse({
      status: HTTP.FORBIDDEN,
      data: policyResult.error
    }, res)
    return
  }

  const connectionResult = parseGetRouteTarget(
    routeRequest.query,
    hostOverride,
    config,
    { onInvalidTerm: logInvalidTerm }
  )
  if (!connectionResult.ok) {
    applyRouteResponse({
      status: HTTP.BAD_REQUEST,
      data: { error: connectionResult.error.message }
    }, res)
    return
  }

  if (
    isConfigCredentialSource(routeRequest.session.sshCredentials) &&
    !isConfiguredSshTarget(config, connectionResult.value.host, connectionResult.value.port)
  ) {
    debug('Blocking SSH GET: server-configured credentials requested for a non-configured target')
    applyRouteResponse({
      status: HTTP.FORBIDDEN,
      data: { error: CONFIG_CREDENTIALS_TARGET_ERROR }
    }, res)
    return
  }

  debug(
    'SSH credentials validated (policy check only), serving client:',
    sanitizeCredentialsForLogging(credentialResult.value, connectionResult.value)
  )

  updateSessionCredentials(expressReq.session, connectionResult.value)
  // This page logs in by itself, and a browser resends cached Basic Auth on
  // any navigation, so a link on another site could pick its env vars and
  // header. They are read from the query only when the browser says the
  // request came from the gateway's own pages or the user. Without
  // Sec-Fetch-Site (non-browser clients, and browsers on a plain-HTTP host
  // name, which send it to no one) they are ignored; the login proceeds.
  const fromGatewayOrUser = isGatewayOrUserNavigation(headerValue(req.headers['sec-fetch-site']))
  if (!fromGatewayOrUser) {
    debug('Ignoring env and header in the query: not a same-origin or user navigation')
  }
  // Only a request carrying its own Basic Auth credentials may set env vars.
  // Credentials the auth middleware filled in from config.user do not count,
  // or an anonymous link could pre-seed env for the operator login (#586).
  const { headerOverride } = processAuthParameters(
    fromGatewayOrUser ? routeRequest.query : {},
    expressReq.session,
    { acceptEnv: fromGatewayOrUser && basicAuth(req) !== undefined }
  )

  await serveSshClient(expressReq, res, connectionResult.value, { hostOverride, headerOverride })
}

/**
 * Refuse a POST that would send server-configured credentials to a host or
 * port other than ssh.host/ssh.port
 */
function rejectConfigCredentialsTarget(res: Response): void {
  debug('Blocking POST auth: server-configured credentials requested for a non-configured target')
  applyRouteResponse({
    status: HTTP.FORBIDDEN,
    data: { error: CONFIG_CREDENTIALS_TARGET_ERROR }
  }, res)
}

/**
 * Internal helper to handle POST authentication route logic
 */
async function handlePostAuthRoute(
  req: Request,
  res: Response,
  config: Config,
  hostOverride?: string
): Promise<void> {
  const expressReq = req as unknown as ExpressRequest
  const routeRequest = extractRouteRequest(expressReq)

  // Merge host from URL into body if not present
  const baseBody: Record<string, unknown> = routeRequest.body ?? {}
  // An empty body host counts as none, so the URL host still applies
  const bodyHost = baseBody['host']
  const shouldMergeHost = hostOverride != null &&
    (bodyHost === undefined || bodyHost === null || bodyHost === '')
  let bodyWithHost: Record<string, unknown> = baseBody

  if (shouldMergeHost && typeof hostOverride === 'string') {
    bodyWithHost = { ...baseBody, host: hostOverride }
  }

  // Credentials filled in from config by the SSO middleware are pinned to
  // ssh.host/ssh.port. Every host and port field the request carries must name
  // that target, checked before parsing so no field can point them elsewhere.
  const usesConfigCredentials = res.locals['webssh2ConfigCredentials'] === true
  if (
    usesConfigCredentials &&
    !hasOnlyConfiguredTargetFields(config, baseBody, routeRequest.query, hostOverride)
  ) {
    rejectConfigCredentialsTarget(res)
    return
  }

  // Process POST authentication request
  const authResult = processPostAuthRequest(
    bodyWithHost,
    routeRequest.query,
    config,
    { onInvalidTerm: logInvalidTerm }
  )

  if (!authResult.ok) {
    applyRouteResponse({
      status: HTTP.BAD_REQUEST,
      data: { error: authResult.error.message }
    }, res)
    return
  }

  const postPolicyResult = evaluateAuthMethodPolicy(config.ssh.allowedAuthMethods, {
    password: authResult.value.credentials.password,
    privateKey: authResult.value.credentials.privateKey
  })

  if (!postPolicyResult.ok) {
    debug('Blocking POST auth due to disallowed auth method: %s', postPolicyResult.error.method)
    applyRouteResponse({
      status: HTTP.FORBIDDEN,
      data: postPolicyResult.error
    }, res)
    return
  }

  if (
    usesConfigCredentials &&
    !isConfiguredSshTarget(config, authResult.value.connection.host, authResult.value.connection.port)
  ) {
    rejectConfigCredentialsTarget(res)
    return
  }

  // Create and apply session updates, in a session with a new id unless it
  // already holds exactly these credentials
  const sessionUpdates = createAuthSessionUpdates(
    authResult.value.credentials,
    authResult.value.connection,
    usesConfigCredentials ? 'config' : undefined
  )
  const rotation = await rotateSessionForCredentials(expressReq, sessionUpdates)
  if (!rotation.ok && rotation.error === 'store-error') {
    applyRouteResponse({
      status: HTTP.INTERNAL_SERVER_ERROR,
      data: { error: HTTP.INTERNAL_ERROR_MESSAGE }
    }, res)
    return
  }
  Object.assign(expressReq.session, sessionUpdates)

  // Log sanitized data
  const sanitized = sanitizeCredentialsForLogging(
    authResult.value.credentials,
    authResult.value.connection
  )
  debug('POST auth - Credentials stored:', sanitized)

  // Body parameters take precedence over query parameters for header overrides.
  // detectSourceType in header-processor checks POST keys first, so when both
  // are present the POST body wins.
  const source = { ...expressReq.query, ...bodyWithHost }
  // processPostAuthRequest only succeeds when the body itself carries
  // username and password, so this request may set env vars (#586)
  const { headerOverride } = processAuthParameters(source, expressReq.session, { acceptEnv: true })

  // Serve the client page
  await handleConnection(expressReq, res, {
    host: authResult.value.connection.host,
    headerOverride
  })
}

/**
 * Create routes with pure handler architecture
 */
export function createRoutesV2(config: Config): Router {
  const router = express.Router()
  const auth = createAuthMiddleware(config)
  // CSRF origin check for the credential POST routes (#580)
  const postOriginGuards = createPostOriginGuards(config)
  // Page routes refuse credentials in the query string (login CSRF by link)
  const urlCredentialGuard = createUrlCredentialGuard(config)
  // The logout route runs only for the gateway's own pages or a typed URL
  const sameOriginGuard = createSameOriginGuard(config)
  
  /**
   * CSP violation report endpoint — unauthenticated, rate-limited, 8 kb cap.
   * Registered only when CSP is active (mode != 'off').
   * Always at the canonical path /csp-report regardless of config.csp.reportUri
   * (A3: only the emitted directive follows reportUri; the handler is fixed).
   */
  if (config.csp.mode !== 'off') {
    registerCspReportRoute(router, {
      rateLimit: { capacity: 10, refillPerSec: 10 / 60, maxKeys: 5000 },
      onViolation: (report, meta) => { logCspViolation(report, meta) }
    })
  }

  /**
   * Root route - uses default config
   */
  router.get('/', urlCredentialGuard, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('GET / - Root route accessed')

    // No credentials on this request: env is ignored and cleared (#586)
    const { headerOverride } = processAuthParameters(expressReq.query, expressReq.session)
    await handleConnection(expressReq, res, { headerOverride })
  }))

  /**
   * Expose server configuration capabilities to clients
   */
  router.get('/config', createRouteHandler(createSshConfigResponse, config))

  /**
   * Host route without parameter - uses config default
   */
  router.get('/host/', urlCredentialGuard, auth, asyncRouteHandler(async (req: Request, res: Response) => {
    debug('GET /host/ - Default host route')
    await handleSshGetRoute(req, res, config)
  }))

  /**
   * Host route with parameter
   */
  router.get('/host/:host', urlCredentialGuard, auth, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    const hostParam = expressReq.params['host']
    // Express route params are always strings for named params, but type allows string[]
    const host = typeof hostParam === 'string' ? hostParam : undefined
    debug(`GET /host/${host} - Specific host route`)
    await handleSshGetRoute(req, res, config, host)
  }))

  /**
   * POST authentication route for SSO/API integration
   */
  router.post('/', ...postOriginGuards, asyncRouteHandler(async (req: Request, res: Response) => {
    debug('POST / - SSO authentication route')
    await handlePostAuthRoute(req, res, config)
  }))

  /**
   * POST /host/:host route for SSO forms that post to specific host endpoints
   * Allows posting to /ssh/host/:host (when mounted under /ssh)
   */
  router.post('/host/:host', ...postOriginGuards, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    const hostParam = expressReq.params['host']
    // Express route params are always strings for named params, but type allows string[]
    const host = typeof hostParam === 'string' ? hostParam : undefined
    debug(`POST /host/${host} - SSO authentication route with host`)
    await handlePostAuthRoute(req, res, config, host)
  }))

  /**
   * Clear credentials route. Same-origin or user-initiated requests only:
   * its Clear-Site-Data header deletes every cookie of the gateway's domain.
   */
  router.get('/clear-credentials', sameOriginGuard, (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('Clearing SSH credentials from session')

    const result = processClearCredentialsRequest(expressReq.session)
    if (!result.ok) {
      res.status(HTTP.INTERNAL_SERVER_ERROR).json({ error: result.error.message })
      return
    }

    const session = expressReq.session as unknown as Record<string, unknown>
    for (const key of result.value.keysToRemove) {
      Reflect.deleteProperty(session, key)
    }

    applyRouteResponse(result.value.response, res)
  })

  /**
   * Force reconnect route
   */
  router.get('/force-reconnect', (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    
    // Clear credentials using session cleaner
    const session = expressReq.session as unknown as Record<string, unknown>
    Reflect.deleteProperty(session, 'sshCredentials')
    
    res.status(HTTP.UNAUTHORIZED).send(HTTP.AUTH_REQUIRED)
  })

  /**
   * Re-authentication route
   */
  router.get('/reauth', (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('GET /reauth - Clearing session and forcing re-authentication')
    
    // Process reauth request with pure handler
    const { keysToRemove, redirectPath } = processReauthRequest(expressReq.session)
    
    // Clear session keys
    const session = expressReq.session as unknown as Record<string, unknown>
    for (const key of keysToRemove) {
      Reflect.deleteProperty(session, key)
    }
    
    // Redirect to login
    res.redirect(redirectPath)
  })

  // Error handler must come after the routes so it receives their errors
  router.use(createErrorHandler())

  return router
}
