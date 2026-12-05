// app/middleware/index.ts
// Central exports and orchestration for middleware

import type { Application, RequestHandler } from 'express'
import type session from 'express-session'
import { createSecurityHeadersMiddleware } from '../security-headers.js'
import { createSessionMiddleware } from './session.middleware.js'
import { createBodyParserMiddleware } from './body-parser.middleware.js'
import { createCookieMiddleware } from './cookie.middleware.js'
import { createSSOAuthMiddleware } from './sso.middleware.js'
import type { Config } from '../types/config.js'

// Re-export individual middleware creators
export { createAuthMiddleware } from './auth.middleware.js'
export { createSessionMiddleware } from './session.middleware.js'
export { createBodyParserMiddleware } from './body-parser.middleware.js'
export { createCookieMiddleware } from './cookie.middleware.js'
export { createSSOAuthMiddleware } from './sso.middleware.js'
export { createCSRFMiddleware, createPostOriginGuards } from './csrf.middleware.js'

/**
 * Apply all middleware to the Express application
 * @param app - Express application instance
 * @param config - Application configuration
 * @param options - `sessionStore` replaces the default in-memory store
 * @returns Object containing references to key middleware
 */
export function applyMiddleware(
  app: Application,
  config: Config,
  options: { sessionStore?: session.Store } = {}
): {
  sessionMiddleware: RequestHandler
} {
  // Security headers should be applied first
  app.use(createSecurityHeadersMiddleware(config))
  
  // Session management
  const sessionMiddleware = options.sessionStore === undefined
    ? createSessionMiddleware(config)
    : createSessionMiddleware(config, options.sessionStore)
  app.use(sessionMiddleware)
  
  // Body parsing
  app.use(createBodyParserMiddleware())
  
  // SSO-related middleware (conditional). The CSRF origin check is mounted
  // per route on the credential POST routes (see createPostOriginGuards).
  if (config.sso.enabled) {
    app.use(createSSOAuthMiddleware(config))
  }
  
  // Cookie management
  app.use(createCookieMiddleware(config))
  
  return { sessionMiddleware }
}
