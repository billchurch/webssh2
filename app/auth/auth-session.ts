// app/auth/auth-session.ts
// The auth state a session holds between requests, and its rules.
//
// Pure: no session object, no I/O. The adapter that reads and writes the
// session's slice is app/auth/auth-session-adapter.ts; every route,
// middleware and socket handler goes through it instead of touching
// `sshCredentials`, `usedBasicAuth`, `authMethod` or `authFailed` itself.

import type { Config } from '../types/config.js'
import type { ProtocolType } from '../services/interfaces.js'
import type { Credentials, SshLogin, SshTarget } from '../validation/ssh-target.js'
import { hasUsableCredential } from './auth-method-policy.js'
import { isBasicAuthTargetAllowed } from './basic-auth-target.js'
import { isConfiguredSshTarget, type CredentialSource } from '../middleware/auth-processor.js'

/** Which HTTP entry point stored a login: Basic Auth (or config.user.*) or a POST */
export type StoredLoginMethod = 'basicAuth' | 'post'

/** A login an HTTP route stored for the socket to connect with */
export interface StoredLogin {
  readonly method: StoredLoginMethod
  /** 'config' for the server-configured `user.*` credentials, pinned to ssh.host/ssh.port */
  readonly source: CredentialSource
  readonly credentials: Credentials
  /**
   * Where to connect. Null while Basic Auth credentials wait for the GET
   * route to name the target (no `ssh.host` configured).
   */
  readonly target: SshTarget | null
}

export interface AuthState {
  readonly login: StoredLogin | null
  /**
   * The last SSH login with the stored credentials failed. The next Basic
   * Auth request (a browser resends its cached header) clears this instead
   * of storing the credentials again, so the user is asked for new ones.
   */
  readonly failed: boolean
}

export const EMPTY_AUTH_STATE: AuthState = Object.freeze({ login: null, failed: false })

export type AuthEvent =
  /** The auth middleware received Basic Auth (or filled in config.user.*) */
  | {
      readonly type: 'basicAuthReceived'
      readonly credentials: Credentials
      readonly source: CredentialSource
      readonly target: SshTarget | null
    }
  /** A POST route parsed credentials and a target from its body */
  | {
      readonly type: 'credentialsPosted'
      readonly credentials: Credentials
      readonly source: CredentialSource
      readonly target: SshTarget
    }
  /** A GET /ssh/host route parsed the target the page connects to */
  | { readonly type: 'targetChosen'; readonly target: SshTarget }
  /** The socket logged in */
  | { readonly type: 'authSucceeded' }
  /** The socket's login with the stored credentials failed */
  | { readonly type: 'authFailed' }
  /** The stored login is dropped; a failure stays recorded (/force-reconnect, withheld Basic Auth) */
  | { readonly type: 'cleared' }
  /** Start over: no login, no failure (/reauth, /clear-credentials) */
  | { readonly type: 'reauthRequested' }

/**
 * The rules, one event per line:
 *
 * | event             | login                                  | failed    |
 * | ----------------- | -------------------------------------- | --------- |
 * | basicAuthReceived | none if failed, else the Basic login   | false     |
 * | credentialsPosted | the POST login                         | unchanged |
 * | targetChosen      | the stored login with this target      | unchanged |
 * | authSucceeded     | unchanged                              | false     |
 * | authFailed        | none                                   | true      |
 * | cleared           | none                                   | unchanged |
 * | reauthRequested   | none                                   | false     |
 *
 * @pure
 */
export function nextAuthState(state: AuthState, event: AuthEvent): AuthState {
  switch (event.type) {
    case 'basicAuthReceived':
      return state.failed
        ? EMPTY_AUTH_STATE
        : { login: storedLogin('basicAuth', event), failed: false }
    case 'credentialsPosted':
      return { login: storedLogin('post', event), failed: state.failed }
    case 'targetChosen':
      return state.login === null
        ? state
        : { login: { ...state.login, target: event.target }, failed: state.failed }
    case 'authSucceeded':
      return { login: state.login, failed: false }
    case 'authFailed':
      return { login: null, failed: true }
    case 'cleared':
      return { login: null, failed: state.failed }
    case 'reauthRequested':
      return EMPTY_AUTH_STATE
    default: {
      const unhandled: never = event
      return unhandled
    }
  }
}

const storedLogin = (
  method: StoredLoginMethod,
  event: {
    readonly credentials: Credentials
    readonly source: CredentialSource
    readonly target: SshTarget | null
  }
): StoredLogin => ({
  method,
  source: event.source,
  credentials: event.credentials,
  target: event.target
})

/**
 * Where stored credentials came from, as the socket logs it when it
 * withholds them: Basic Auth, server config (user.*), or a POST body
 */
export type SessionCredentialSource = 'basicAuth' | 'config' | 'post'

/** Why the socket asks the client for credentials instead of connecting */
export type ManualAuthReason =
  | 'noLogin'
  | 'failed'
  | 'telnet'
  | 'configTargetNotPinned'
  | 'basicAuthTargetNotAllowed'
  /** The page asked its socket not to use the stored login (#721) */
  | 'declinedByPage'
  | 'unusableLogin'

export type AuthResolution =
  | {
      readonly method: 'manual'
      readonly reason: ManualAuthReason
      /** Stored credentials this protocol may not use, or null */
      readonly withheld: SessionCredentialSource | null
    }
  | {
      readonly method: StoredLoginMethod
      readonly login: SshLogin
      readonly source: CredentialSource
    }

const manual = (
  reason: ManualAuthReason,
  withheld: SessionCredentialSource | null = null
): AuthResolution => ({ method: 'manual', reason, withheld })

const withheldSource = (login: StoredLogin): SessionCredentialSource => {
  if (login.source === 'config') {
    return 'config'
  }
  return login.method
}

/**
 * A socket whose page declined the session's stored login asks the client
 * for credentials, whatever the session holds. A page served after a
 * cross-site request that left the session as it was does this, so the
 * login stored for another target is never used for its target (#721).
 * @pure
 */
export function declinedAuth(): AuthResolution {
  return manual('declinedByPage')
}

/**
 * Decide how a socket logs in: with the stored login (Basic Auth or POST),
 * or by asking the client (manual).
 *
 * - After a failure, always ask (the cached login just failed).
 * - Telnet never uses stored logins; they are SSH-only.
 * - Server-configured credentials connect only to ssh.host/ssh.port (#586).
 * - Basic Auth credentials connect only to an allowed target. The HTTP
 *   route enforces this already; checking again covers sessions stored
 *   before an upgrade or a config change.
 * - A login needs a target and a password or private key.
 *
 * @pure
 */
export function resolveAuth(
  state: AuthState,
  config: Config,
  protocol: ProtocolType = 'ssh'
): AuthResolution {
  const { login } = state
  if (state.failed) {
    return manual('failed')
  }
  if (login === null) {
    return manual('noLogin')
  }
  if (protocol === 'telnet') {
    return manual('telnet', withheldSource(login))
  }
  const { target } = login
  if (
    login.source === 'config' &&
    (target === null || !isConfiguredSshTarget(config, target.host, target.port))
  ) {
    return manual('configTargetNotPinned')
  }
  if (target === null || !hasUsableCredential(login.credentials)) {
    return manual('unusableLogin')
  }
  if (
    login.method === 'basicAuth' &&
    login.source === 'client' &&
    !isBasicAuthTargetAllowed(config, target.host, target.port)
  ) {
    return manual('basicAuthTargetNotAllowed')
  }
  return {
    method: login.method,
    login: { target, credentials: login.credentials },
    source: login.source
  }
}
