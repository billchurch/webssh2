// server
// app/auth/auth-pipeline.ts

import type { IncomingMessage } from 'node:http'
import { createNamespacedDebug } from '../logger.js'
import type { SshLogin } from '../validation/ssh-target.js'
import { maskSensitive } from '../utils/data-masker.js'
import type { Config } from '../types/config.js'
import type { ProtocolType } from '../services/interfaces.js'
import type { CredentialSource } from '../middleware/auth-processor.js'
import {
  declinedAuth,
  resolveAuth,
  type AuthResolution,
  type SessionCredentialSource
} from './auth-session.js'
import { readAuthState } from './auth-session-adapter.js'
import { ManualAuthProvider, type AuthMethod } from './providers/index.js'

export type { AuthProvider, AuthMethod } from './providers/index.js'
export type { SessionCredentialSource } from './auth-session.js'

const debug = createNamespacedDebug('auth-pipeline')

type SessionRequest = IncomingMessage & { session?: unknown }

/**
 * A socket's login method: the stored login {@link resolveAuth} picked from
 * the session when the socket connected, until the client sends its own
 * credentials (manual), which then take over.
 */
export class UnifiedAuthPipeline {
  private readonly resolution: AuthResolution
  private manual: ManualAuthProvider | null = null
  private readonly storedLoginDeclined: boolean

  /**
   * @param options.declineStoredLogin - the page asked this socket not to
   *   use the session's stored login or env vars (#721)
   */
  constructor(
    req: SessionRequest,
    config: Config,
    protocol: ProtocolType = 'ssh',
    options: { readonly declineStoredLogin?: boolean } = {}
  ) {
    this.storedLoginDeclined = options.declineStoredLogin === true
    this.resolution = this.storedLoginDeclined
      ? declinedAuth()
      : resolveAuth(readAuthState(req.session, config), config, protocol)
    if (this.resolution.method === 'manual') {
      debug('Using Manual Auth provider: %s', this.resolution.reason)
      if (this.resolution.withheld !== null) {
        debug('Withholding %s session credentials from %s', this.resolution.withheld, protocol)
      }
    } else {
      debug('Using stored %s login', this.resolution.method)
    }
  }

  /**
   * True when the session's env vars apply to this socket's logins: not on
   * a socket whose page declined the session's stored login (#721)
   */
  usesSessionEnv(): boolean {
    return !this.storedLoginDeclined
  }

  /**
   * The source of session credentials this pipeline refused to use for the
   * socket's protocol, or null when none were withheld
   */
  getWithheldCredentialSource(): SessionCredentialSource | null {
    return this.resolution.method === 'manual' ? this.resolution.withheld : null
  }

  /**
   * Get authentication method
   */
  getAuthMethod(): AuthMethod {
    return this.current().method
  }

  /**
   * Check if already authenticated
   */
  isAuthenticated(): boolean {
    return this.getCredentials() !== null
  }

  /**
   * Get credentials from current provider
   */
  getCredentials(): SshLogin | null {
    return this.current().login
  }

  /**
   * Where the current credentials came from. Credentials an HTTP route
   * stored from the server configuration (user.*, including those the SSO
   * middleware filled in) are 'config'; manual credentials always came from
   * the client.
   */
  getCredentialSource(): CredentialSource {
    return this.current().source
  }

  /** The login in use: the client's own once it sent one, else the stored one */
  private current(): { method: AuthMethod; login: SshLogin | null; source: CredentialSource } {
    if (this.manual !== null) {
      return { method: 'manual', login: this.manual.getCredentials(), source: 'client' }
    }
    if (this.resolution.method === 'manual') {
      return { method: 'manual', login: null, source: 'client' }
    }
    return this.resolution
  }

  /**
   * Set a parsed login for manual auth and force switch to manual provider
   */
  setManualCredentials(login: SshLogin): void {
    debug('Switching to manual auth provider for new credentials')
    const manualProvider = new ManualAuthProvider()
    manualProvider.setCredentials(login)
    this.manual = manualProvider
    debug('Manual credentials set: %O', maskSensitive(login))
  }

  /**
   * Check if provider requires auth request (manual only)
   */
  requiresAuthRequest(): boolean {
    return this.getAuthMethod() === 'manual' && !this.isAuthenticated()
  }
}
