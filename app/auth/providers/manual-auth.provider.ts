// app/auth/providers/manual-auth.provider.ts
// Manual authentication provider implementation

import { isValidCredentials, type Credentials } from '../../validation/credentials.js'
import type { AuthProvider, AuthMethod } from './auth-provider.interface.js'

/**
 * Manual Auth Provider - waits for credentials via WebSocket
 */
export class ManualAuthProvider implements AuthProvider {
  private credentials: Credentials | null = null

  setCredentials(creds: Credentials): void {
    this.credentials = creds
  }

  getCredentials(): Credentials | null {
    return this.credentials
  }

  getAuthMethod(): AuthMethod {
    return 'manual'
  }

  isAuthenticated(): boolean {
    return this.credentials !== null && isValidCredentials(this.credentials)
  }
}
