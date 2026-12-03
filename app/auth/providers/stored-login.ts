// app/auth/providers/stored-login.ts
// Read the SSH login an HTTP route stored in the session

import type { Config } from '../../types/config.js'
import { hasUsableCredential } from '../auth-method-policy.js'
import { createNamespacedDebug } from '../../logger.js'
import {
  parseCredentials,
  parseSshTarget,
  type SshLogin
} from '../../validation/ssh-target.js'

const debug = createNamespacedDebug('auth:stored-login')

const logInvalidTerm = (): void => {
  debug('Ignoring invalid stored term, using config.ssh.term')
}

/**
 * Parse the credentials and target stored in the session. The session is
 * storage, not a typed value, so what an HTTP entry point parsed is parsed
 * again here, where it re-enters as a login. Returns null when either part
 * is malformed or there is no password or private key to log in with.
 */
export function parseStoredLogin(stored: unknown, config: Config): SshLogin | null {
  if (typeof stored !== 'object' || stored === null) {
    return null
  }

  const record = stored as Record<string, unknown>
  const credentials = parseCredentials(record)
  if (!credentials.ok || !hasUsableCredential(credentials.value)) {
    return null
  }

  const target = parseSshTarget(
    { host: record['host'], port: record['port'], term: record['term'] },
    config,
    { onInvalidTerm: logInvalidTerm }
  )
  if (!target.ok) {
    return null
  }

  return { target: target.value, credentials: credentials.value }
}
