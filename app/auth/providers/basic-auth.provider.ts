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
 * adapter. The socket's login choice is {@link resolveAuth}; this view is
 * kept for callers that only ask whether a Basic Auth login is stored.
 */
export class BasicAuthProvider implements AuthProvider {
  constructor(
    private readonly req: SessionRequest,
    private readonly config?: Config
  ) {}

  getCredentials(): SshLogin | null {
    if (this.config === undefined) {
      return null
    }
    const resolution = resolveAuth(readAuthState(this.req.session, this.config), this.config)
    return resolution.method === 'basicAuth' ? resolution.login : null
  }

  getAuthMethod(): AuthMethod {
    return 'basicAuth'
  }

  isAuthenticated(): boolean {
    const state = readAuthState(this.req.session, this.config ?? FALLBACK_TARGET_DEFAULTS)
    return state.login?.method === 'basicAuth'
  }
}
