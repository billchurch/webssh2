// app/auth/credential-processor.ts
// The shape of the SSH credentials a session stores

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
