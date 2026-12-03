// app/routes/routes-v2.ts
// Refactored routes using pure handlers and adapters

import express, { type Router, type Request, type Response } from 'express'
import basicAuth from 'basic-auth'
import handleConnection from '../connectionHandler.js'
import { createNamespacedDebug, logCspViolation } from '../logger.js'
import { createAuthMiddleware, createPostOriginGuards } from '../middleware/index.js'
import { processAuthParameters, type AuthSession } from '../auth/auth-utils.js'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { createSafeKey, safeGet } from '../utils/safe-property-access.js'
import { evaluateAuthMethodPolicy } from '../auth/auth-method-policy.js'
import {
  CONFIG_CREDENTIALS_TARGET_ERROR,
  isConfigCredentialSource,
  isConfiguredSshTarget
} from '../middleware/auth-processor.js'

// Import pure handlers
import {
  validateSshRouteCredentials,
  processPostAuthRequest,
  createAuthSessionUpdates,
  processReauthRequest,
  processClearCredentialsRequest,
  validateConnectionParameters,
  hasOnlyConfiguredTargetFields,
  sanitizeCredentialsForLogging,
  type SshRouteRequest,
  type SshConnectionParams
} from './handlers/ssh-handler.js'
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

type ConnectionParamsInput = Partial<{
  host: string
  port: string
  term: string
}>

const queryKeys = {
  port: createSafeKey('port'),
  sshterm: createSafeKey('sshterm')
} as const

function buildConnectionParams(
  query: SshRouteRequest['query'],
  hostOverride?: string
): ConnectionParamsInput {
  const host = typeof hostOverride === 'string' && hostOverride !== '' ? hostOverride : undefined
  const portValue = safeGet(query, queryKeys.port)
  const termValue = safeGet(query, queryKeys.sshterm)
  const port = typeof portValue === 'string' && portValue !== '' ? portValue : undefined
  const term = typeof termValue === 'string' && termValue !== '' ? termValue : undefined

  const params: ConnectionParamsInput = {}
  if (host != null) {
    params.host = host
  }
  if (port != null) {
    params.port = port
  }
  if (term != null) {
    params.term = term
  }

  return params
}

function updateSessionCredentials(
  session: AuthSession & Record<string, unknown>,
  connection: SshConnectionParams
): void {
  const existing = session.sshCredentials
  if (existing == null) {
    return
  }

  session.sshCredentials = {
    ...existing,
    host: connection.host,
    port: connection.port,
    ...(typeof connection.term === 'string' ? { term: connection.term } : {})
  }
  debug('Updated session credentials with host/port/term from URL')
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
  const routeRequest = extractRouteRequest(expressReq)

  const credentialResult = validateSshRouteCredentials(routeRequest.session.sshCredentials)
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

  const connectionResult = validateConnectionParameters(
    buildConnectionParams(routeRequest.query, hostOverride),
    config
  )
  if (!connectionResult.ok) {
    applyRouteResponse({
      status: 400,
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
  // Only a request carrying its own Basic Auth credentials may set env vars.
  // Credentials the auth middleware filled in from config.user do not count,
  // or an anonymous link could pre-seed env for the operator login (#586).
  processAuthParameters(routeRequest.query, expressReq.session, {
    acceptEnv: basicAuth(req) !== undefined
  })

  // Determine connection mode based on whether host was provided in URL
  // 'host-locked' means the host/port are fixed from the URL and cannot be changed
  const isHostLocked = hostOverride !== undefined && hostOverride !== ''

  // Build connection options, only including locked values if host is locked
  const connectionOptions = isHostLocked
    ? {
        host: connectionResult.value.host,
        connectionMode: 'host-locked' as const,
        lockedHost: connectionResult.value.host,
        lockedPort: connectionResult.value.port
      }
    : {
        host: connectionResult.value.host,
        connectionMode: 'full' as const
      }

  await handleConnection(expressReq, res, connectionOptions)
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
  const shouldMergeHost = hostOverride != null && routeRequest.body?.['host'] == null
  let bodyWithHost: Record<string, unknown> = baseBody

  if (shouldMergeHost && typeof hostOverride === 'string') {
    bodyWithHost = { ...baseBody, host: hostOverride }
  }

  // Process POST authentication request
  const authResult = processPostAuthRequest(
    bodyWithHost,
    routeRequest.query,
    config
  )

  if (authResult.ok) {
    // Continue with session updates
  } else {
    applyRouteResponse({
      status: 400,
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

  // Credentials filled in from config by the SSO middleware are pinned to ssh.host/ssh.port
  const usesConfigCredentials = res.locals['webssh2ConfigCredentials'] === true
  if (
    usesConfigCredentials &&
    (
      !isConfiguredSshTarget(config, authResult.value.connection.host, authResult.value.connection.port) ||
      !hasOnlyConfiguredTargetFields(config, baseBody, routeRequest.query, hostOverride)
    )
  ) {
    debug('Blocking POST auth: server-configured credentials requested for a non-configured target')
    applyRouteResponse({
      status: HTTP.FORBIDDEN,
      data: { error: CONFIG_CREDENTIALS_TARGET_ERROR }
    }, res)
    return
  }

  // Create and apply session updates
  const sessionUpdates = createAuthSessionUpdates(
    authResult.value.credentials,
    authResult.value.connection,
    usesConfigCredentials ? 'config' : undefined
  )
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
  processAuthParameters(source, expressReq.session, { acceptEnv: true })

  // Serve the client page
  await handleConnection(expressReq, res, {
    host: authResult.value.connection.host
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
  router.get('/', asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('GET / - Root route accessed')

    // No credentials on this request: env is ignored and cleared (#586)
    processAuthParameters(expressReq.query, expressReq.session)
    await handleConnection(expressReq, res)
  }))

  /**
   * Expose server configuration capabilities to clients
   */
  router.get('/config', createRouteHandler(createSshConfigResponse, config))

  /**
   * Host route without parameter - uses config default
   */
  router.get('/host/', auth, asyncRouteHandler(async (req: Request, res: Response) => {
    debug('GET /host/ - Default host route')
    await handleSshGetRoute(req, res, config)
  }))

  /**
   * Host route with parameter
   */
  router.get('/host/:host', auth, asyncRouteHandler(async (req: Request, res: Response) => {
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
   * Clear credentials route
   */
  router.get('/clear-credentials', (req: Request, res: Response) => {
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
