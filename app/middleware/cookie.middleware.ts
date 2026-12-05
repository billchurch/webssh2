// app/middleware/cookie.middleware.ts
// Cookie management middleware

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import { HTTP } from '../constants/index.js'
import type { Config } from '../types/config.js'
import { readAuthState } from '../auth/auth-session-adapter.js'

/**
 * Create cookie middleware for storing connection information: the target
 * of the session's stored login, never its credentials
 * @param config - config.ssh.port and config.ssh.term for the stored target
 * @returns Express middleware handler
 */
export function createCookieMiddleware(config: Config): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const session = (req as Request & { session?: unknown }).session
    const target = readAuthState(session, config).login?.target ?? null

    if (target !== null) {
      const cookieData = { host: target.host, port: target.port }
      res.cookie(HTTP.COOKIE, JSON.stringify(cookieData), {
        httpOnly: false,
        path: HTTP.PATH,
        sameSite: HTTP.SAMESITE_POLICY.toLowerCase() as 'strict',
      })
    }

    next()
  }
}
