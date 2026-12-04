// server
// app/auth/auth-pipeline.ts

import type { IncomingMessage } from 'node:http'
import { createNamespacedDebug } from '../logger.js'
import type { SshLogin } from '../validation/ssh-target.js'
import { maskSensitive } from '../utils/data-masker.js'
import type { Config } from '../types/config.js'
import type { AuthSession } from './auth-utils.js'
import type { ProtocolType } from '../services/interfaces.js'
import {
  isConfigCredentialSource,
  isConfiguredSshTarget,
  type CredentialSource
} from '../middleware/auth-processor.js'
import { isBasicAuthTargetAllowed } from './basic-auth-target.js'
import { parseStoredLogin } from './providers/stored-login.js'
import {
  BasicAuthProvider,
  ManualAuthProvider,
  PostAuthProvider,
  type AuthProvider,
  type AuthMethod,
} from './providers/index.js'

export type { AuthProvider, AuthMethod } from './providers/index.js'

const debug = createNamespacedDebug('auth-pipeline')

/**
 * Where credentials an HTTP route stored in the session came from: Basic
 * Auth, server config (ssh.user.*), or a POST body (SSO form or headers)
 */
export type SessionCredentialSource = 'basicAuth' | 'config' | 'post'

type ExtendedRequest = IncomingMessage & {
  session?: AuthSession
  res?: unknown
}

/**
 * Unified Authentication Pipeline
 * Handles all three authentication methods through a common interface
 */
export class UnifiedAuthPipeline {
  private provider: AuthProvider | null = null
  private withheldSource: SessionCredentialSource | null = null

  constructor(
    private readonly req: ExtendedRequest,
    private readonly config: Config,
    private readonly protocol: ProtocolType = 'ssh'
  ) {
    this.detectAuthProvider()
  }

  /**
   * Detect which authentication provider to use based on request
   */
  private detectAuthProvider(): void {
    // Skip Basic Auth provider if auth recently failed
    // This ensures fresh credentials are prompted instead of reusing cached failed ones
    if (this.req.session?.authFailed === true) {
      debug('Skipping Basic Auth due to recent auth failure, using Manual Auth provider')
      this.provider = new ManualAuthProvider()
      return
    }

    // Session credentials are only ever stored by the SSH routes, for SSH.
    // The telnet namespace never logs in with them: it asks the user.
    if (this.protocol === 'telnet') {
      this.withheldSource = this.storedCredentialSource()
      if (this.withheldSource !== null) {
        debug('Withholding %s session credentials from telnet, using Manual Auth provider', this.withheldSource)
      }
      this.provider = new ManualAuthProvider()
      return
    }

    // Server-configured credentials may only auto-connect to ssh.host/ssh.port
    if (this.hasUnpinnedConfigCredentials()) {
      debug('Ignoring server-configured credentials for a non-configured target, using Manual Auth provider')
      this.provider = new ManualAuthProvider()
      return
    }

    // Basic Auth credentials may only auto-connect to an allowed target. The
    // HTTP route already enforces this; re-checking here covers sessions
    // stored before an upgrade or a config change.
    if (this.hasDisallowedBasicAuthTarget()) {
      debug('Ignoring Basic Auth credentials for a target that is not allowed, using Manual Auth provider')
      this.provider = new ManualAuthProvider()
      return
    }

    // Check for Basic Auth first (session-based)
    if (this.req.session?.usedBasicAuth === true && this.req.session.sshCredentials != null) {
      debug('Detected Basic Auth provider')
      this.provider = new BasicAuthProvider(this.req, this.config)
      return
    }

    // Check for POST Auth (session-based)
    if (this.req.session?.authMethod === 'POST' && this.req.session.sshCredentials != null) {
      debug('Detected POST Auth provider')
      this.provider = new PostAuthProvider(this.req, this.config)
      return
    }

    // Default to Manual Auth
    debug('Using Manual Auth provider')
    this.provider = new ManualAuthProvider()
  }

  /**
   * The source of the session's stored credentials, or null when the
   * session holds none that a provider would auto-connect with
   */
  private storedCredentialSource(): SessionCredentialSource | null {
    const session = this.req.session
    const creds = session?.sshCredentials
    if (session === undefined || creds == null) {
      return null
    }
    if (isConfigCredentialSource(creds)) {
      return 'config'
    }
    if (session.usedBasicAuth === true) {
      return 'basicAuth'
    }
    return session.authMethod === 'POST' ? 'post' : null
  }

  private hasUnpinnedConfigCredentials(): boolean {
    const creds = this.req.session?.sshCredentials
    if (creds == null || !isConfigCredentialSource(creds)) {
      return false
    }
    return !isConfiguredSshTarget(this.config, creds.host, creds.port)
  }

  private hasDisallowedBasicAuthTarget(): boolean {
    const session = this.req.session
    const creds = session?.sshCredentials
    if (session?.usedBasicAuth !== true || creds == null || isConfigCredentialSource(creds)) {
      return false
    }
    const login = parseStoredLogin(creds, this.config)
    return login !== null && !isBasicAuthTargetAllowed(this.config, login.target.host, login.target.port)
  }

  /**
   * The source of session credentials this pipeline refused to use for the
   * socket's protocol, or null when none were withheld
   */
  getWithheldCredentialSource(): SessionCredentialSource | null {
    return this.withheldSource
  }

  /**
   * Get the current auth provider
   */
  getProvider(): AuthProvider | null {
    return this.provider
  }

  /**
   * Get authentication method
   */
  getAuthMethod(): AuthMethod | null {
    return this.provider?.getAuthMethod() ?? null
  }

  /**
   * Check if already authenticated
   */
  isAuthenticated(): boolean {
    return this.provider?.isAuthenticated() ?? false
  }

  /**
   * Get credentials from current provider
   */
  getCredentials(): SshLogin | null {
    return this.provider?.getCredentials() ?? null
  }

  /**
   * Where the current provider's credentials came from. Credentials an HTTP
   * route stored from the server configuration (user.*, including those the
   * SSO middleware filled in) carry the 'config' marker in the session;
   * manual credentials always came from the client.
   */
  getCredentialSource(): CredentialSource {
    if (this.provider === null || this.provider instanceof ManualAuthProvider) {
      return 'client'
    }
    return isConfigCredentialSource(this.req.session?.sshCredentials) ? 'config' : 'client'
  }

  /**
   * Set a parsed login for manual auth and force switch to manual provider
   */
  setManualCredentials(login: SshLogin): void {
    debug('Switching to manual auth provider for new credentials')
    const manualProvider = new ManualAuthProvider()
    manualProvider.setCredentials(login)
    this.provider = manualProvider
    debug('Manual credentials set: %O', maskSensitive(login))
  }

  /**
   * Get masked credentials for logging
   */
  getMaskedCredentials(): unknown {
    const creds = this.getCredentials()
    return creds == null ? null : maskSensitive(creds)
  }

  /**
   * Check if provider requires auth request (manual only)
   */
  requiresAuthRequest(): boolean {
    return this.provider instanceof ManualAuthProvider && !this.isAuthenticated()
  }
}
