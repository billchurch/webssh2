// app/auth/providers/basic-auth.provider.ts
// Basic authentication provider: a view of the session's stored Basic Auth login

import type { IncomingMessage } from 'node:http'
import type { SshLogin, SshTargetDefaults } from '../../validation/ssh-target.js'
import { DEFAULTS } from '../../constants/index.js'
import type { Config } from '../../types/config.js'
import { resolveAuth } from '../auth-session.js'
import { readAuthState } from '../auth-session-adapter.js'
import type { AuthProvider, AuthMethod } from './auth-provider.interface.js'

type SessionRequest = IncomingMessage & { session?: unknown }

const FALLBACK_TARGET_DEFAULTS: SshTargetDefaults = {
  ssh: { port: DEFAULTS.SSH_PORT, term: DEFAULTS.SSH_TERM }
}

/**
 * The session's stored Basic Auth login, read through the auth session
 * adapter. Compatibility view only: the server itself uses
 * {@link resolveAuth}; this stays for callers (tests among them) that ask
 * whether a Basic Auth login is stored. Without a config, the stored target
 * is read with the built-in SSH port and term defaults.
 */
export class BasicAuthProvider implements AuthProvider {
  constructor(
    private readonly req: SessionRequest,
    private readonly config?: Config
  ) {}

  getCredentials(): SshLogin | null {
    const { login } = readAuthState(this.req.session, this.defaults())
    if (login?.method !== 'basicAuth' || login.target === null) {
      return null
    }
    if (this.config !== undefined) {
      const resolution = resolveAuth({ login, failed: false }, this.config)
      return resolution.method === 'basicAuth' ? resolution.login : null
    }
    return { target: login.target, credentials: login.credentials }
  }

  getAuthMethod(): AuthMethod {
    return 'basicAuth'
  }

  isAuthenticated(): boolean {
    return this.getCredentials() !== null
  }

  private defaults(): SshTargetDefaults {
    return this.config ?? FALLBACK_TARGET_DEFAULTS
  }
}
