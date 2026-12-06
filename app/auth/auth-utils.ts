// app/auth/auth-utils.ts
// Orchestration layer for authentication utilities
// Delegates to pure function modules for business logic

import { createNamespacedDebug } from '../logger.js'

import { processHeaderParams, type HeaderOverride } from './header-processor.js'
export type { HeaderOverride, HeaderValues, SourceType } from './header-processor.js'

import type { SshCredentials } from './credential-processor.js'
export type { SshCredentials } from './credential-processor.js'

import { extractEnvironmentVars } from './session-processor.js'

const debug = createNamespacedDebug('auth-utils')

// Legacy interface for backward compatibility
export interface AuthSession {
  sshCredentials?: SshCredentials
  usedBasicAuth?: boolean
  authMethod?: string
  envVars?: Record<string, string>
  /** Prevents auto-reconnect with cached failed credentials after auth failure */
  authFailed?: boolean
  /** Set by the socket after an SSH login succeeds with this session */
  sshLoginVerified?: boolean
  /** Socket.IO handshake token put in the client page (app/security/socket-token.ts) */
  socketToken?: string
  [k: string]: unknown
}

/**
 * Parameters that apply to the request carrying them and are never stored
 * in the session
 */
export interface RequestParameters {
  /** Header text and background for the page this request renders */
  readonly headerOverride?: HeaderOverride
}

/**
 * Resolve the header override carried by a URL query or POST body.
 *
 * The override applies only to the page this request renders and is never
 * written to the session (ADR 0007): an anonymous link can't pre-seed it
 * for a later login, and a request that carries only presentation
 * parameters creates no session. A request whose header values are all
 * rejected (e.g. an invalid background, #583) or that carries only legacy
 * keys (`headerStyle`, `header.color`, #102) has no override, so the
 * configured or default header is used.
 */
export function resolveHeaderOverride(
  source: Record<string, unknown> | undefined
): HeaderOverride | undefined {
  return processHeaderParams(source) ?? undefined
}

/**
 * Process environment variables from URL query or POST body.
 *
 * Env vars are only taken from a request that also carries credentials
 * (`acceptEnv: true`), and each such request fully replaces any earlier
 * value. Every other request clears session.envVars, so an unauthenticated
 * link (e.g. GET /ssh/?env=...) cannot pre-seed env vars for a login the
 * user performs later (#586).
 *
 * Wrapper for backward compatibility - mutates session.
 */
export function processEnvironmentVariables(
  source: Record<string, unknown>,
  session: AuthSession,
  acceptEnv = false,
  options: { readonly keepSessionEnv?: boolean } = {}
): void {
  const envVars = acceptEnv ? extractEnvironmentVars(source) : null
  if (envVars != null) {
    session.envVars = envVars
    return
  }

  if (!acceptEnv && source['env'] !== undefined) {
    debug('Ignoring env parameter on a request without credentials')
  }
  if (options.keepSessionEnv === true) {
    return
  }
  if (session.envVars !== undefined) {
    delete session.envVars
    debug('Env vars cleared from session')
  }
}

/**
 * Process all authentication parameters from source (query/body)
 * Wrapper for backward compatibility
 */
export interface AuthParameterOptions {
  /** True only when this request also carries credentials (#586) */
  acceptEnv?: boolean
  /**
   * True leaves the session's env vars as they are instead of clearing
   * them, for a request another site sent (#721). A request whose own env
   * vars are accepted still replaces them.
   */
  keepSessionEnv?: boolean
}

/**
 * Apply a request's parameters: env vars go to the session (only with
 * credentials), the header override is returned for this request's page.
 * Nothing else from the query or body is stored, so a request without
 * credentials leaves the session untouched and creates none.
 */
export function processAuthParameters(
  source: Record<string, unknown>,
  session: AuthSession,
  options: AuthParameterOptions = {}
): RequestParameters {
  processEnvironmentVariables(source, session, options.acceptEnv === true, {
    keepSessionEnv: options.keepSessionEnv === true
  })
  const headerOverride = resolveHeaderOverride(source)
  return headerOverride === undefined ? {} : { headerOverride }
}
