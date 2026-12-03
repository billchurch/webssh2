// app/middleware/sso.middleware.ts
// Single Sign-On (SSO) authentication middleware

import type { Request, Response, NextFunction, RequestHandler } from 'express'
import { DEFAULTS } from '../constants/index.js'
import type { Config } from '../types/config.js'

/**
 * Create SSO authentication middleware
 * @param config - Application configuration
 * @returns Express middleware handler
 */
export function createSSOAuthMiddleware(config: Config): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isPost(req)) {
      next()
      return
    }

    if (containsSsoHeaders(req) || hasCredentialsInBody(req)) {
      next()
      return
    }

    if (shouldApplyDefaults(config) && applyDefaultCredentials(req, config)) {
      // Lets routes pin these credentials to the configured ssh.host/ssh.port
      res.locals['webssh2ConfigCredentials'] = true
    }

    next()
  }
}

type RequestWithMutableBody = Request & { body?: unknown }

const isPost = (req: Request): boolean => req.method === 'POST'

const containsSsoHeaders = (req: Request): boolean => {
  const usernameHeader = req.headers[DEFAULTS.SSO_HEADERS.USERNAME]
  const passwordHeader = req.headers[DEFAULTS.SSO_HEADERS.PASSWORD]
  return usernameHeader != null && passwordHeader != null
}

const hasCredentialsInBody = (req: Request): boolean => {
  const body = normalizeBody((req as RequestWithMutableBody).body)
  if (body === undefined) {
    return false
  }

  const username = toFilledString(readOwnField(body, 'username'))
  const password = toFilledString(readOwnField(body, 'password'))
  return username !== undefined && password !== undefined
}

const shouldApplyDefaults = (config: Config): boolean => {
  if (!config.sso.enabled) {
    return false
  }
  return toFilledString(config.user.name) !== undefined &&
    toFilledString(config.user.password) !== undefined
}

/**
 * Fill a POST's missing credentials from user.name/user.password. The
 * configured password only ever goes with the configured username, so the
 * password is filled only when the request sends none and names no account,
 * or names exactly user.name (after the trim parseCredentials applies; SSH
 * usernames are case-sensitive). A request that sends a password but no
 * username gets user.name and stays pinned. Any other shape is left as the
 * user's own POST. Returns whether config credentials were applied.
 */
const applyDefaultCredentials = (req: Request, config: Config): boolean => {
  const body = normalizeBody((req as RequestWithMutableBody).body)
  const rawUsername = readOwnField(body, 'username')
  const passwordSupplied = toFilledString(readOwnField(body, 'password')) !== undefined
  const usernameAbsent = isAbsentUsername(rawUsername)

  if (!usernameAbsent && (passwordSupplied || !isConfiguredUsername(rawUsername, config))) {
    return false
  }

  const mutableBody = ensureMutableBody(req as RequestWithMutableBody)
  if (usernameAbsent) {
    mutableBody['username'] = config.user.name
  }
  if (!passwordSupplied) {
    mutableBody['password'] = config.user.password
  }
  return true
}

// Own properties only, so nothing inherited can stand in for a field
const readOwnField = (
  body: Record<string, unknown> | undefined,
  field: 'username' | 'password'
): unknown => {
  if (body === undefined) {
    return undefined
  }
  const descriptor = Object.getOwnPropertyDescriptor(body, field)
  return descriptor?.value as unknown
}

const isAbsentUsername = (value: unknown): boolean => {
  if (value === undefined || value === null) {
    return true
  }
  return typeof value === 'string' && value.trim() === ''
}

const isConfiguredUsername = (value: unknown, config: Config): boolean => {
  if (typeof value !== 'string') {
    return false
  }
  return value.trim() === (config.user.name ?? '').trim()
}

const ensureMutableBody = (req: RequestWithMutableBody): Record<string, unknown> => {
  const normalized = normalizeBody(req.body)
  if (normalized !== undefined) {
    req.body = normalized
    return normalized
  }

  const newBody: Record<string, unknown> = {}
  req.body = newBody
  return newBody
}

const normalizeBody = (body: unknown): Record<string, unknown> | undefined => {
  if (body === undefined || body === null) {
    return undefined
  }
  if (typeof body === 'object' && !Array.isArray(body)) {
    return body as Record<string, unknown>
  }
  return undefined
}

const toFilledString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  if (value === '') {
    return undefined
  }
  return value
}
