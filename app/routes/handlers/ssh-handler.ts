// app/routes/handlers/ssh-handler.ts
// Pure functions for SSH route handling logic
// Note: SSH validation errors are now handled via WebSocket 'connection-error' events
// and displayed in the client-side ConnectionErrorModal.

import type { Result } from '../../types/result.js'
import type { Config } from '../../types/config.js'
import type { AuthSession } from '../../auth/auth-utils.js'
import { HEADERS, HTTP } from '../../constants/index.js'
import { isConfiguredSshTarget } from '../../middleware/auth-processor.js'
import { hasUsableCredential } from '../../auth/auth-method-policy.js'
import {
  parseCredentials,
  parseSshTarget,
  type Credentials,
  type ParseSshTargetOptions,
  type SshTarget
} from '../../validation/ssh-target.js'

export interface SshRouteRequest {
  session: AuthSession
  query: Record<string, unknown>
  params: Record<string, string>
  body?: Record<string, unknown>
  headers: Record<string, unknown>
}

export interface SshRouteResponse {
  status: number
  headers?: Record<string, string>
  data?: unknown
  redirect?: string
}

/** HTTP 400 body for POST credentials that are missing or malformed */
export const POST_CREDENTIALS_ERROR = 'Missing required fields: username and password'

/**
 * Parse the target of a GET /ssh/host route: the URL host (or config.ssh.host
 * when the path has none), and the `port` and `sshterm` query parameters.
 */
export const parseGetRouteTarget = (
  query: Record<string, unknown>,
  hostOverride: string | undefined,
  config: Config,
  options: ParseSshTargetOptions = {}
): Result<SshTarget> =>
  parseSshTarget(
    {
      host: isUnset(hostOverride) ? config.ssh.host : hostOverride,
      port: query['port'],
      term: query['sshterm']
    },
    config,
    options
  )

/**
 * Process POST authentication request: the body's username and password,
 * and the target from the body, then the query, then config.ssh.host/port.
 */
export const processPostAuthRequest = (
  body: Record<string, unknown>,
  query: Record<string, unknown>,
  config: Config,
  options: ParseSshTargetOptions = {}
): Result<{
  credentials: Credentials
  connection: SshTarget
}> => {
  const normalizedBody = toPlainRecord(body)
  const credentialsResult = parseCredentials({
    username: normalizedBody['username'],
    password: normalizedBody['password']
  })
  // Only username and password are read from the body, so the usable
  // method here is the password
  if (!credentialsResult.ok || !hasUsableCredential(credentialsResult.value)) {
    return { ok: false, error: new Error(POST_CREDENTIALS_ERROR) }
  }

  const connectionResult = parseSshTarget(
    {
      host: firstSet([normalizedBody['host'], query['host'], query['hostname']]) ?? config.ssh.host,
      port: firstSet([normalizedBody['port'], query['port']]),
      term: firstSet([normalizedBody['sshterm'], query['sshterm']])
    },
    config,
    options
  )
  if (!connectionResult.ok) {
    return connectionResult
  }

  return {
    ok: true,
    value: {
      credentials: credentialsResult.value,
      connection: connectionResult.value
    }
  }
}

/**
 * Check that every host and port a POST request supplies (URL path, body or
 * query) names the configured ssh.host/ssh.port. Used when the request relies
 * on server-configured credentials, so no field can point them elsewhere.
 */
export const hasOnlyConfiguredTargetFields = (
  config: Config,
  body: Record<string, unknown>,
  query: Record<string, unknown>,
  hostOverride?: string
): boolean => {
  const hostCandidates: unknown[] = [
    hostOverride,
    body['host'],
    body['hostname'],
    query['host'],
    query['hostname']
  ]
  const portCandidates: unknown[] = [body['port'], query['port']]

  const hostsOk = hostCandidates.every(candidate =>
    isUnset(candidate) ||
    (typeof candidate === 'string' && isConfiguredSshTarget(config, candidate, config.ssh.port))
  )
  const portsOk = portCandidates.every(candidate =>
    isUnset(candidate) || toPortNumber(candidate) === config.ssh.port
  )

  return hostsOk && portsOk
}

const isUnset = (value: unknown): boolean =>
  value === undefined || value === null || value === ''

const toPortNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'string' && /^\d{1,5}$/.test(value)) {
    return Number(value)
  }
  return undefined
}

/** Where /reauth sends the browser after clearing the session's auth state */
export const REAUTH_REDIRECT_PATH = '/ssh'

/**
 * The response to /clear-credentials. It asks the browser to drop cached
 * Basic credentials, so the next /ssh/host/ visit cannot restore the session
 * without a new login. The route clears the session's auth state itself.
 */
export const CLEAR_CREDENTIALS_RESPONSE: SshRouteResponse = Object.freeze({
  status: HTTP.OK,
  headers: { [HEADERS.CLEAR_SITE_DATA]: HTTP.CLEAR_SITE_DATA_COOKIES },
  data: { message: HTTP.CREDENTIALS_CLEARED }
})

/**
 * Create sanitized credentials for logging
 */
export const sanitizeCredentialsForLogging = (
  credentials: Credentials,
  connection: SshTarget
): Record<string, unknown> => {
  return {
    username: credentials.username,
    host: connection.host,
    port: connection.port,
    hasPassword: credentials.password !== undefined,
    hasPrivateKey: credentials.privateKey !== undefined,
    term: connection.term
  }
}

/**
 * The first candidate that is set (not missing, null or empty). It is returned
 * as it is, so a malformed value is rejected by the parser, not skipped.
 */
const firstSet = (candidates: unknown[]): unknown =>
  candidates.find(candidate => !isUnset(candidate))

const toPlainRecord = (value: Record<string, unknown> | null | undefined): Record<string, unknown> => {
  if (value === undefined || value === null) {
    return {}
  }
  return value
}
