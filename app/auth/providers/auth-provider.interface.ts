// app/auth/providers/auth-provider.interface.ts
// Common interface for authentication providers

import type { SshLogin } from '../../validation/ssh-target.js'

export type AuthMethod = 'manual' | 'basicAuth' | 'post'

/**
 * Interface for authentication providers
 * Each provider implements a specific authentication strategy
 */
export interface AuthProvider {
  /**
   * Get the parsed login (target and credentials) from the authentication source
   * @returns The login, or null if not available
   */
  getCredentials(): SshLogin | null
  
  /**
   * Get the authentication method used by this provider
   * @returns Authentication method identifier
   */
  getAuthMethod(): AuthMethod
  
  /**
   * Check if the user is authenticated with this provider
   * @returns true if authenticated
   */
  isAuthenticated(): boolean
}