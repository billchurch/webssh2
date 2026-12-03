/**
 * Authentication service implementation
 */

import { randomUUID } from 'node:crypto'
import type {
  AuthService,
  AuthResult,
  ServiceDependencies
} from '../interfaces.js'
import type { SshLogin } from '../../validation/ssh-target.js'
import {
  createSessionId,
  createUserId,
  type SessionId,
  type UserId
} from '../../types/branded.js'
import { ok, err, type Result } from '../../state/types.js'
import type { SessionStore } from '../../state/store.js'
import { DEFAULTS } from '../../constants/index.js'
// import { UnifiedAuthPipeline } from '../../auth/auth-pipeline.js' // Not used yet
import debug from 'debug'

const logger = debug('webssh2:services:auth')

/**
 * In-memory auth cache for session validation
 */
interface AuthCache {
  sessionId: SessionId
  userId: UserId
  username: string
  method: 'basic' | 'manual' | 'post' | 'keyboard-interactive'
  createdAt: number
  expiresAt: number
}

export class AuthServiceImpl implements AuthService {
  private readonly authCache = new Map<SessionId, AuthCache>()
  private readonly sessionTimeout: number

  constructor(
    private readonly deps: ServiceDependencies,
    private readonly store: SessionStore
  ) {
    this.sessionTimeout = deps.config.session.sessionTimeout ?? DEFAULTS.SESSION_TIMEOUT_MS
  }

  /**
   * Issue a session for a login. The login was parsed at the entry point
   * (validation/ssh-target.ts), so it is not checked again here.
   */
  authenticate(login: SshLogin): Promise<Result<AuthResult>> {
    try {
      this.logAuthenticationAttempt(login)

      // Every login gets its own session id. Never reuse one by username:
      // store state, terminals and SFTP transfer ownership are keyed by it.
      const authResult = this.issueNewSession(login)
      this.cacheAuthentication(authResult)

      logger('Authentication successful for:', login.credentials.username)
      return Promise.resolve(ok(authResult))
    } catch (error) {
      logger('Authentication failed:', error)
      const failure = error instanceof Error ? error : new Error('Authentication failed')
      return Promise.resolve(err(failure))
    }
  }

  /**
   * Validate a session
   */
  validateSession(sessionId: SessionId): Result<boolean> {
    const cached = this.authCache.get(sessionId)
    
    if (cached === undefined) {
      logger('Session not found:', sessionId)
      return ok(false)
    }

    // Check if session is expired
    if (cached.expiresAt < Date.now()) {
      logger('Session expired:', sessionId)
      this.authCache.delete(sessionId)
      return ok(false)
    }

    // Check store state
    const state = this.store.getState(sessionId)
    if (state?.auth.status !== 'authenticated') {
      logger('Session not authenticated in store:', sessionId)
      return ok(false)
    }

    return ok(true)
  }

  private logAuthenticationAttempt({ target, credentials }: SshLogin): void {
    logger('Authenticating user:', credentials.username)
    logger('Auth credentials:', {
      username: credentials.username,
      host: target.host,
      port: target.port,
      hasPassword: credentials.password !== undefined,
      hasPrivateKey: credentials.privateKey !== undefined,
      hasPassphrase: credentials.passphrase !== undefined
    })
  }

  private issueNewSession({ target, credentials }: SshLogin): AuthResult {
    const sessionId = createSessionId(randomUUID())
    const userId = createUserId(randomUUID())
    this.store.createSession(sessionId)

    this.store.dispatch(sessionId, {
      type: 'AUTH_SUCCESS',
      payload: {
        username: credentials.username,
        method: 'manual'
      }
    })

    this.store.dispatch(sessionId, {
      type: 'CONNECTION_START',
      payload: {
        host: target.host,
        port: target.port
      }
    })

    const expiresAt = Date.now() + this.sessionTimeout

    return {
      sessionId,
      userId,
      username: credentials.username,
      method: 'manual',
      expiresAt
    }
  }

  private cacheAuthentication(result: AuthResult): void {
    const expiration = result.expiresAt ?? Date.now() + this.sessionTimeout
    this.authCache.set(result.sessionId, {
      sessionId: result.sessionId,
      userId: result.userId,
      username: result.username,
      method: result.method,
      createdAt: Date.now(),
      expiresAt: expiration
    })
  }

  /**
   * Revoke a session
   */
  revokeSession(sessionId: SessionId): Promise<Result<void>> {
    try {
      logger('Revoking session:', sessionId)

      // Check if session exists
      const state = this.store.getState(sessionId)
      if (state === undefined) {
        return Promise.resolve(err(new Error('Session not found')))
      }

      // Remove from cache
      this.authCache.delete(sessionId)

      // Update store state
      this.store.dispatch(sessionId, {
        type: 'AUTH_LOGOUT'
      })

      // Clean up session from store
      this.store.removeSession(sessionId)

      logger('Session revoked:', sessionId)
      return Promise.resolve(ok(undefined))
    } catch (error) {
      logger('Failed to revoke session:', error)
      return Promise.resolve(err(error instanceof Error ? error : new Error('Failed to revoke session')))
    }
  }

  /**
   * Get session info
   */
  getSessionInfo(sessionId: SessionId): Result<AuthResult | null> {
    const cached = this.authCache.get(sessionId)
    
    if (cached === undefined) {
      return ok(null)
    }

    // Check if expired
    if (cached.expiresAt < Date.now()) {
      this.authCache.delete(sessionId)
      return ok(null)
    }

    return ok({
      sessionId: cached.sessionId,
      userId: cached.userId,
      username: cached.username,
      method: cached.method,
      expiresAt: cached.expiresAt
    })
  }

  /**
   * Clean up expired sessions (can be called periodically)
   */
  cleanupExpiredSessions(): void {
    const now = Date.now()
    const expiredSessions: SessionId[] = []

    for (const [sessionId, cache] of this.authCache.entries()) {
      if (cache.expiresAt < now) {
        expiredSessions.push(sessionId)
      }
    }

    for (const sessionId of expiredSessions) {
      logger('Cleaning up expired session:', sessionId)
      this.authCache.delete(sessionId)
      this.store.removeSession(sessionId)
    }

    if (expiredSessions.length > 0) {
      logger(`Cleaned up ${expiredSessions.length} expired sessions`)
    }
  }
}
