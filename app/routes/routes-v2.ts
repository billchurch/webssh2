// app/routes/routes-v2.ts
// Refactored routes using pure handlers and adapters

import express, { type Router, type Request, type Response } from 'express'
import basicAuth from 'basic-auth'
import handleConnection from '../connectionHandler.js'
import { createNamespacedDebug, logCspViolation } from '../logger.js'
import { createAuthMiddleware, createPostOriginGuards } from '../middleware/index.js'
import { readBasicAuthWithheld, type BasicAuthWithheld } from '../middleware/auth.middleware.js'
import { storeLoginInSession } from '../middleware/session-rotation.js'
import {
  createSameOriginGuard,
  createUrlCredentialGuard,
  mayRequestChangeSession
} from '../middleware/request-guards.middleware.js'
import {
  processAuthParameters,
  type AuthSession,
  type HeaderOverride
} from '../auth/auth-utils.js'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { evaluateAuthMethodPolicy, hasUsableCredential } from '../auth/auth-method-policy.js'
import {
  CONFIG_CREDENTIALS_TARGET_ERROR,
  isConfiguredSshTarget
} from '../middleware/auth-processor.js'
import type { AuthEvent, StoredLogin } from '../auth/auth-session.js'
import {
  persistRequestAuthEvent,
  readAuthState,
  resetAuthSession
} from '../auth/auth-session-adapter.js'
import type {
  SocketSessionRequest,
  SocketSessionWriteDeps
} from '../socket/adapters/socket-session-write.js'

// Import pure handlers
import {
  parseGetRouteTarget,
  processPostAuthRequest,
  CLEAR_CREDENTIALS_RESPONSE,
  REAUTH_REDIRECT_PATH,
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

const sessionWriteDeps: SocketSessionWriteDeps = {
  onError: (stage, error) => {
    if (stage !== 'missing') {
      debug('Session %s error: %O', stage, error)
    }
  }
}

const headerValue = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value

/** Log an invalid sshterm that was replaced by config.ssh.term */
const logInvalidTerm = (): void => {
  debug('Ignoring invalid sshterm, using config.ssh.term')
}

/**
 * Why the session's stored login can't log in, or null when it can: there
 * is none, or it has no password or private key
 */
const storedLoginError = (login: StoredLogin | null): string | null => {
  if (login === null) {
    return 'Missing SSH credentials in session'
  }
  return hasUsableCredential(login.credentials) ? null : 'Either password or private key required'
}

interface ServeClientOptions {
  /** Host from the URL; locks the page to that host and port */
  readonly hostOverride: string | undefined
  /** false opens the login form instead of connecting on load */
  readonly autoConnect?: false
  /** This request's header override (never stored, ADR 0007) */
  readonly headerOverride?: HeaderOverride | undefined
  /** true: the page neither shows nor connects with the session's stored login */
  readonly declineStoredLogin?: true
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
  const { hostOverride, autoConnect, headerOverride, declineStoredLogin } = options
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

  await handleConnection(req, res, {
    ...connectionOptions,
    ...(autoConnect === undefined ? {} : { autoConnect }),
    ...(declineStoredLogin === undefined ? {} : { declineStoredLogin })
  })
}

/**
 * Serve the page without credentials, so it opens the login form with the
 * host prefilled. Used when the auth middleware withheld the request's Basic
 * Auth credentials: the target is not allowed for them, or (cross-site) a
 * failed login is still recorded.
 *
 * After a cross-site request the session is left as it was, so it may still
 * hold a login for another target: the page neither shows that login nor
 * lets its socket connect with it (#721).
 */
async function serveLoginForTarget(
  req: ExpressRequest,
  res: Response,
  config: Config,
  hostOverride: string | undefined,
  withheld: BasicAuthWithheld
): Promise<void> {
  const sessionKept = withheld === 'kept'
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

  // No credentials kept: env is ignored, and cleared unless the session
  // was left as it was (#586, #721). Another site's link does not pick the
  // header text of the gateway's login form either.
  const { headerOverride } = processAuthParameters(
    sessionKept ? {} : routeRequest.query,
    req.session,
    { keepSessionEnv: sessionKept }
  )
  await serveSshClient(req, res, connectionResult.value, {
    hostOverride,
    autoConnect: false,
    headerOverride,
    ...(sessionKept ? { declineStoredLogin: true } : {})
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
  // Auth credentials
  const withheld = readBasicAuthWithheld(res)
  if (withheld !== null) {
    await serveLoginForTarget(expressReq, res, config, hostOverride, withheld)
    return
  }
  const routeRequest = extractRouteRequest(expressReq)

  const login = readAuthState(expressReq.session, config).login
  const loginError = storedLoginError(login)
  if (login === null || loginError !== null) {
    applyRouteResponse({
      status: HTTP.UNAUTHORIZED,
      headers: { [HTTP.AUTHENTICATE]: HTTP.REALM },
      data: { error: loginError }
    }, res)
    return
  }

  const policyResult = evaluateAuthMethodPolicy(config.ssh.allowedAuthMethods, {
    password: login.credentials.password,
    privateKey: login.credentials.privateKey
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
    login.source === 'config' &&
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
    sanitizeCredentialsForLogging(login.credentials, connectionResult.value)
  )

  // Reloaded first, so a failure a socket recorded since the auth
  // middleware saved is kept
  const targetWrite = await persistRequestAuthEvent(
    expressReq,
    { type: 'targetChosen', target: connectionResult.value },
    config,
    sessionWriteDeps
  )
  if (targetWrite === 'missing' || targetWrite === 'store-error') {
    // The stored login can't be pointed at this target, so this page must
    // not connect with it
    applyRouteResponse({
      status: HTTP.INTERNAL_SERVER_ERROR,
      data: { error: HTTP.INTERNAL_ERROR_MESSAGE }
    }, res)
    return
  }
  debug('Updated session credentials with host/port/term from URL')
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
  const posted: AuthEvent = {
    type: 'credentialsPosted',
    credentials: authResult.value.credentials,
    target: authResult.value.connection,
    source: usesConfigCredentials ? 'config' : 'client'
  }
  if (!(await storeLoginInSession(expressReq, posted, config))) {
    applyRouteResponse({
      status: HTTP.INTERNAL_SERVER_ERROR,
      data: { error: HTTP.INTERNAL_ERROR_MESSAGE }
    }, res)
    return
  }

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
  // The routes that end a login (/clear-credentials, /force-reconnect,
  // /reauth) run only for the gateway's own pages or a typed URL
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

    // No credentials on this request: env is ignored, and cleared (#586)
    // unless another site sent the request. Such a request does not pick the
    // header text either: the page may connect with the stored login (#721).
    const fromOtherSite = !mayRequestChangeSession(req)
    const { headerOverride } = processAuthParameters(
      fromOtherSite ? {} : expressReq.query,
      expressReq.session,
      { keepSessionEnv: fromOtherSite }
    )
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

    resetAuthSession(expressReq.session, config)
    applyRouteResponse(CLEAR_CREDENTIALS_RESPONSE, res)
  })

  /**
   * Force reconnect route. Same-origin or user-initiated requests only, so
   * another site can't end the user's login with an <img> or a link.
   */
  router.get('/force-reconnect', sameOriginGuard, asyncRouteHandler(async (req: Request, res: Response) => {
    // Drops the stored login; a recorded failure stays, so a cached Basic
    // Auth header still can't refill it. Reloaded first, so a failure a
    // socket recorded during this request is kept.
    const write = await persistRequestAuthEvent(
      req as unknown as SocketSessionRequest,
      { type: 'cleared' },
      config,
      sessionWriteDeps
    )
    if (write === 'store-error') {
      res.status(HTTP.INTERNAL_SERVER_ERROR).send(HTTP.INTERNAL_ERROR_MESSAGE)
      return
    }
    // 'missing': the store holds no such session, so nothing to clear
    res.status(HTTP.UNAUTHORIZED).send(HTTP.AUTH_REQUIRED)
  }))

  /**
   * Re-authentication route. Same-origin or user-initiated requests only, so
   * another site can't end the user's login with an <img> or a link.
   */
  router.get('/reauth', sameOriginGuard, (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('GET /reauth - Clearing session and forcing re-authentication')
    
    // The whole auth state goes, and the env vars with it, so they don't
    // carry over to the next user of the session
    resetAuthSession(expressReq.session, config)
    res.redirect(REAUTH_REDIRECT_PATH)
  })

  // Error handler must come after the routes so it receives their errors
  router.use(createErrorHandler())

  return router
}
