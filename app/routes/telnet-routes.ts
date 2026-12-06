// app/routes/telnet-routes.ts
// Telnet routes mirroring the SSH route pattern

import express, { type Router, type Request, type Response } from 'express'
import handleConnection from '../connectionHandler.js'
import { createNamespacedDebug } from '../logger.js'
import { HTTP, TELNET_DEFAULTS } from '../constants/index.js'
import type { Config } from '../types/config.js'
import {
  processAuthParameters,
  type AuthParameterOptions,
  type AuthSession
} from '../auth/auth-utils.js'
import { asyncRouteHandler, createErrorHandler } from './adapters/express-adapter.js'
import { createPostOriginGuards } from '../middleware/csrf.middleware.js'
import {
  createUrlCredentialGuard,
  mayRequestChangeSession
} from '../middleware/request-guards.middleware.js'

const debug = createNamespacedDebug('routes:telnet')

type ExpressRequest = Request & {
  session: AuthSession & Record<string, unknown>
  sessionID: string
}

/**
 * Env handling for a telnet page request: the session's env vars are kept
 * when another site sent it (a link, or a cross-site form post), cleared
 * otherwise (#586, #721)
 */
const envOptionsFor = (req: Request): AuthParameterOptions => ({
  keepSessionEnv: !mayRequestChangeSession(req)
})

/**
 * Create telnet routes with protocol-specific configuration.
 * Mirrors the SSH route structure but simplified for telnet connections.
 */
export function createTelnetRoutes(config: Config): Router {
  const router = express.Router()

  // CSRF origin check for the credential POST routes (#580)
  const postOriginGuards = createPostOriginGuards(config)
  // Page routes refuse credentials in the query string (login CSRF by link)
  const urlCredentialGuard = createUrlCredentialGuard(config)

  // Telnet routes never put credentials into the session, so
  // processAuthParameters ignores any `env` parameter on them, and clears
  // the session's env vars unless another site sent the request (#586, #721)

  /**
   * Root route - full connection mode, protocol: telnet
   */
  router.get('/', urlCredentialGuard, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('GET / - Telnet root route accessed')

    const { headerOverride } = processAuthParameters(
      expressReq.query,
      expressReq.session,
      envOptionsFor(req)
    )
    await handleConnection(
      expressReq,
      res,
      { connectionMode: 'full', protocol: 'telnet', headerOverride }
    )
  }))

  /**
   * Expose telnet server configuration to clients
   */
  router.get('/config', (_req: Request, res: Response) => {
    debug('GET /config - Telnet config endpoint')
    const telnetConfig = config.telnet
    res.setHeader('Cache-Control', 'no-store')
    res.status(HTTP.OK).json({
      protocol: 'telnet',
      defaultPort: telnetConfig?.defaultPort ?? TELNET_DEFAULTS.PORT,
      term: telnetConfig?.term ?? TELNET_DEFAULTS.TERM,
    })
  })

  /**
   * Host route with parameter - host-locked mode
   */
  router.get('/host/:host', urlCredentialGuard, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    const hostParam = expressReq.params['host']
    const host = typeof hostParam === 'string' ? hostParam : undefined
    debug(`GET /host/${host ?? 'unknown'} - Telnet host-locked route`)

    const { headerOverride } = processAuthParameters(
      expressReq.query,
      expressReq.session,
      envOptionsFor(req)
    )

    const portParam = expressReq.query['port']
    const parsedPort = typeof portParam === 'string' && portParam !== ''
      ? Number(portParam)
      : Number.NaN
    const lockedPort = Number.isFinite(parsedPort) ? parsedPort : TELNET_DEFAULTS.PORT

    await handleConnection(
      expressReq,
      res,
      {
        protocol: 'telnet',
        connectionMode: 'host-locked',
        ...(host === undefined ? {} : { lockedHost: host, host }),
        lockedPort,
        headerOverride,
      }
    )
  }))

  /**
   * POST root - SSO form submission for telnet
   */
  router.post('/', ...postOriginGuards, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    debug('POST / - Telnet SSO form submission')

    const body = expressReq.body as Record<string, unknown> | undefined
    const host = typeof body?.['host'] === 'string' ? body['host'] : undefined

    const { headerOverride } = processAuthParameters(
      expressReq.query,
      expressReq.session,
      envOptionsFor(req)
    )
    await handleConnection(
      expressReq,
      res,
      {
        protocol: 'telnet',
        connectionMode: 'full',
        ...(host === undefined ? {} : { host }),
        headerOverride,
      }
    )
  }))

  /**
   * POST /host/:host - SSO form submission with host locked
   */
  router.post('/host/:host', ...postOriginGuards, asyncRouteHandler(async (req: Request, res: Response) => {
    const expressReq = req as unknown as ExpressRequest
    const hostParam = expressReq.params['host']
    const host = typeof hostParam === 'string' ? hostParam : undefined
    debug(`POST /host/${host ?? 'unknown'} - Telnet SSO form with host`)

    const { headerOverride } = processAuthParameters(
      expressReq.query,
      expressReq.session,
      envOptionsFor(req)
    )
    await handleConnection(
      expressReq,
      res,
      {
        protocol: 'telnet',
        connectionMode: 'host-locked',
        ...(host === undefined ? {} : { lockedHost: host, host }),
        headerOverride,
      }
    )
  }))

  // Error handler must come after the routes so it receives their errors
  router.use(createErrorHandler())

  return router
}
