// app/auth/providers/manual-auth.provider.ts
// Manual authentication provider implementation

import type { SshLogin } from '../../validation/ssh-target.js'
import type { AuthProvider, AuthMethod } from './auth-provider.interface.js'

/**
 * Manual Auth Provider - waits for credentials via WebSocket.
 * The socket entry point parses them, so a login set here is already valid.
 */
export class ManualAuthProvider implements AuthProvider {
  private login: SshLogin | null = null

  setCredentials(login: SshLogin): void {
    this.login = login
  }

  getCredentials(): SshLogin | null {
    return this.login
  }

  getAuthMethod(): AuthMethod {
    return 'manual'
  }

  isAuthenticated(): boolean {
    return this.login !== null
  }
}
