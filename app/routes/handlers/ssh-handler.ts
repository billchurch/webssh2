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

/** HTTP 401 body for session credentials that are malformed */
export const SESSION_CREDENTIALS_ERROR = 'Invalid credentials'

/**
 * Parse the credentials an earlier request stored in the session (Basic Auth
 * or server-configured). The session is storage, not a typed value, so it is
 * parsed when read, and must carry a password or a private key.
 */
export const parseSessionCredentials = (stored: unknown): Result<Credentials> => {
  if (stored === undefined || stored === null) {
    return { ok: false, error: new Error('Missing SSH credentials in session') }
  }

  const parsed = parseCredentials(stored)
  if (!parsed.ok) {
    return { ok: false, error: new Error(SESSION_CREDENTIALS_ERROR) }
  }
  if (!hasUsableCredential(parsed.value)) {
    return { ok: false, error: new Error('Either password or private key required') }
  }
  return parsed
}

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

/**
 * Create session updates from successful authentication
 */
export const createAuthSessionUpdates = (
  credentials: Credentials,
  connection: SshTarget,
  credentialSource?: 'config'
): Record<string, unknown> => {
  return {
    sshCredentials: {
      ...credentials,
      host: connection.host,
      port: connection.port,
      term: connection.term,
      ...(credentialSource === undefined ? {} : { credentialSource })
    },
    sshHost: connection.host,
    sshPort: connection.port,
    sshterm: connection.term,
    authMethod: 'POST'
  }
}

/**
 * Process re-authentication request
 */
export const processReauthRequest = (
  session: AuthSession
): { keysToRemove: string[], redirectPath: string } => {
  const standardKeys = [
    'sshCredentials',
    'privateKey', 
    'passphrase',
    'username',
    'userpassword',
    'sshhost',
    'sshport',
    'sshterm'
  ]

  // Find any additional auth-related keys
  const sessionKeys = Object.keys(session)
  const authRelatedKeys = sessionKeys.filter(key => 
    key.toLowerCase().includes('auth') || 
    key.toLowerCase().includes('ssh')
  )

  const allKeysToRemove = [...new Set([...standardKeys, ...authRelatedKeys])]

  return {
    keysToRemove: allKeysToRemove,
    redirectPath: '/ssh'
  }
}

/**
 * Process clear-credentials request
 * Selects the same keys as re-authentication plus the session env vars.
 * The response asks the browser to drop cached Basic credentials, so the
 * next /ssh/host/ visit cannot restore the session without a new login.
 * The caller removes the keys from the session and sends the response.
 */
export const processClearCredentialsRequest = (
  session: AuthSession
): Result<{ keysToRemove: string[], response: SshRouteResponse }> => {
  const { keysToRemove } = processReauthRequest(session)

  return {
    ok: true,
    value: {
      keysToRemove: [...new Set([...keysToRemove, 'envVars'])],
      response: {
        status: HTTP.OK,
        headers: { [HEADERS.CLEAR_SITE_DATA]: HTTP.CLEAR_SITE_DATA_COOKIES },
        data: { message: HTTP.CREDENTIALS_CLEARED }
      }
    }
  }
}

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
