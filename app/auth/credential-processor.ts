// app/auth/credential-processor.ts
// Pure functions for processing request parameters stored with SSH credentials

/**
 * SSH credentials as the session stores them.
 *
 * The session is storage, not a typed value: it holds what an entry point
 * parsed (validation/ssh-target.ts) plus `credentialSource`, and is parsed
 * again when read. Its `host` is null when Basic Auth or config credentials
 * were stored with no `ssh.host` configured.
 */
export interface SshCredentials {
  host?: string | null
  port?: number
  username?: string
  password?: string
  privateKey?: string
  passphrase?: string
  term?: string | null
  [k: string]: unknown // For backward compatibility
}

/**
 * Extract ready timeout from parameters
 * Pure function - no side effects
 */
export function extractReadyTimeout(params: Record<string, unknown>): number | null {
  const timeout = params['readyTimeout']

  if (typeof timeout === 'number' && timeout > 0) {
    return Math.min(timeout, 300000) // Max 5 minutes
  }

  if (typeof timeout === 'string') {
    const parsed = Number.parseInt(timeout, 10)
    if (!Number.isNaN(parsed) && parsed > 0) {
      return Math.min(parsed, 300000) // Max 5 minutes
    }
  }

  return null
}
