import { createUrlCredentialGuard } from './middleware/request-guards.middleware.js'
import express, { type Application, type RequestHandler } from 'express'
import type session from 'express-session'
import type { Server as HttpServer } from 'node:http'
import type { Server as IOServer } from 'socket.io'
import { getConfig } from './config.js'
import initSocket from './socket-v2.js'
import { createRoutesV2 as createRoutes } from './routes/routes-v2.js'
import { createTelnetRoutes } from './routes/telnet-routes.js'
import { applyMiddleware } from './middleware/index.js'
import { createServer, startServer } from './server.js'
import { configureSocketIO, configureTelnetNamespace } from './io.js'
import { handleError, ConfigError } from './errors.js'
import {
  createAppStructuredLogger,
  createNamespacedDebug,
  applyLoggingConfiguration,
  logHttpRequestError,
  logSecurityPostureWarning,
  shutdownLogging
} from './logger.js'
import { createFinalErrorHandler } from './middleware/error-handler.middleware.js'
import { auditSecurityPosture } from './security-posture.js'
import { MESSAGES } from './constants/index.js'
import { getClientPublicPath } from './client-path.js'
import type { Config } from './types/config.js'
import { createServices } from './services/factory.js'
import type { Services } from './services/interfaces.js'
import { extractErrorMessage } from './utils/error-messages.js'
import { setHandlerThemingConfig } from './connectionHandler.js'
import { setLoadedThemingForInjection } from './services/theming/index.js'
import { cacheControlForAsset } from './utils/static-cache.js'
import { isTrustProxyEnabled } from './config/trust-proxy.js'
import { createConnectionAdmission } from './socket/adapters/connection-admission.js'

const debug = createNamespacedDebug('app')

// Shared options for both static asset mounts. setHeaders runs after
// serve-static writes its default Cache-Control, so the explicit setHeader
// below wins; do not also pass maxAge/immutable here (one mechanism only).
const STATIC_OPTIONS: Parameters<typeof express.static>[1] = {
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath): void => {
    res.setHeader('Cache-Control', cacheControlForAsset(filePath))
  },
}

export interface CreateAppOptions {
  /** Session store; defaults to a new in-memory store */
  readonly sessionStore?: session.Store
}

export function createAppAsync(appConfig: Config, options: CreateAppOptions = {}): {
  app: Application
  sessionMiddleware: RequestHandler
} {
  const app = express()
  app.disable('x-powered-by')
  // Must precede every middleware that reads req.secure, req.ip or
  // req.protocol (security headers, session cookie, rate limiting).
  const { trustProxy } = appConfig.http
  if (isTrustProxyEnabled(trustProxy)) {
    app.set('trust proxy', trustProxy)
  }
  try {
    const clientPath = getClientPublicPath()
    const { sessionMiddleware } = applyMiddleware(
      app,
      appConfig,
      options.sessionStore === undefined ? {} : { sessionStore: options.sessionStore }
    )
    const sshRoutes = createRoutes(appConfig)
    // The raw client page is also a static file: refuse credentials in its
    // query string as the page routes do
    const urlCredentialGuard = createUrlCredentialGuard(appConfig)
    app.use('/ssh/assets', urlCredentialGuard, express.static(clientPath, STATIC_OPTIONS))
    app.use('/ssh', sshRoutes)

    if (appConfig.telnet?.enabled === true) {
      const telnetRoutes = createTelnetRoutes(appConfig)
      app.use('/telnet/assets', urlCredentialGuard, express.static(clientPath, STATIC_OPTIONS))
      app.use('/telnet', telnetRoutes)
    }

    // Last: malformed requests get one structured record, never a stack trace
    app.use(createFinalErrorHandler({ logHttpRequestError }))

    return { app, sessionMiddleware }
  } catch (err) {
    const message = extractErrorMessage(err)
    throw new ConfigError(`${MESSAGES.EXPRESS_APP_CONFIG_ERROR}: ${message}`)
  }
}

/**
 * The log sinks (one syslog connection for the process) live as long as the
 * HTTP server.
 */
function closeLoggingWithServer(server: HttpServer): void {
  server.once('close', () => {
    const closed = shutdownLogging()
    if (!closed.ok) {
      debug('Closing log transports failed: %s', closed.error.message)
    }
  })
}

export async function initializeServerAsync(): Promise<{
  server: HttpServer
  io: IOServer
  app: Application
  config: Config
  services: Services
}> {
  try {
    const appConfig = await getConfig()
    debug('Configuration loaded asynchronously')

    applyLoggingConfiguration(appConfig.logging)

    for (const warning of auditSecurityPosture(appConfig)) {
      logSecurityPostureWarning(warning)
    }

    // Pre-warm the theming injection cache and wire the resolved theming
    // config into the connection handler. When theming is disabled (or
    // missing), the handler falls back to the legacy injection path with
    // zero observable behavior change.
    const themingCfg = appConfig.options.theming
    setHandlerThemingConfig(themingCfg)
    if (themingCfg?.enabled === true) {
      setLoadedThemingForInjection(themingCfg)
    }

    // Build the services once and pass them down
    const { services } = createServices(appConfig)
    debug('Services initialized')

    const { app, sessionMiddleware } = createAppAsync(appConfig)
    const server = createServer(app)
    closeLoggingWithServer(server)
    const cfgForIO = appConfig as unknown as {
      getCorsConfig: () => { origin: string[]; methods: string[]; credentials: boolean }
    }
    const ioLogger = createAppStructuredLogger({ config: appConfig })
    const ioDeps = {
      logger: ioLogger,
      admission: createConnectionAdmission({
        ledger: services.connections,
        http: appConfig.http,
        logger: ioLogger,
        preLoginRoom: () => services.preLogin?.hasRoom() ?? true,
        preLoginMakeRoom: () => services.preLogin?.makeRoom() ?? false
      }),
      preLogin: services.preLogin,
      tokenSecret: appConfig.session.secret,
      ...(appConfig.session.sessionTimeout === undefined
        ? {}
        : { tokenMaxAgeMs: appConfig.session.sessionTimeout })
    }
    const io = configureSocketIO(server, sessionMiddleware, cfgForIO, ioDeps)

    // Pass services to socket initialization (SSH)
    initSocket(io as Parameters<typeof initSocket>[0], appConfig, services, 'ssh')

    // Configure telnet namespace if enabled
    const telnetIo = configureTelnetNamespace(server, sessionMiddleware, appConfig, ioDeps)
    if (telnetIo !== null) {
      initSocket(telnetIo as Parameters<typeof initSocket>[0], appConfig, services, 'telnet')
      debug('Telnet Socket.IO namespace initialized')
    }

    startServer(server, appConfig)
    debug('Server initialized asynchronously')
    return { server, io, app, config: appConfig, services }
  } catch (err) {
    if (err instanceof Error) {
      handleError(err)
    } else {
      handleError(new Error(String(err)))
    }
    process.exit(1)
  }
}
