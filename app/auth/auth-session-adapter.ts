// app/auth/auth-session-adapter.ts
// Adapter: the one place that reads and writes the auth slice of a session.
//
// The slice is `sshCredentials` (with its `credentialSource` marker),
// `usedBasicAuth`, `authMethod`, `authFailed`, `sshHost`, `sshPort` and
// `sshterm`. `headerOverride` (one request only, ADR 0007), `envVars` and
// the replay keys are not part of it. The rules live in the pure core
// (app/auth/auth-session.ts); this file turns a session into an AuthState
// and back.
//
// The session is storage, not a typed value, so what an entry point parsed
// is parsed again here when it is read (ADR 0013).

import { createNamespacedDebug } from '../logger.js'
import {
  SESSION_LOGIN_CLIENT_KEY,
  SESSION_LOGIN_VERIFIED_KEY
} from '../middleware/session-store-policy.js'
import {
  parseCredentials,
  parseSshTarget,
  type SshTarget,
  type SshTargetDefaults
} from '../validation/ssh-target.js'
import {
  EMPTY_AUTH_STATE,
  nextAuthState,
  type AuthEvent,
  type AuthState,
  type StoredLogin
} from './auth-session.js'
import {
  reloadRequestSession,
  saveRequestSession,
  writeSocketSession,
  type SocketSessionData,
  type SocketSessionRequest,
  type SocketSessionWriteDeps,
  type SocketSessionWriteStage
} from '../socket/adapters/socket-session-write.js'

const debug = createNamespacedDebug('auth:session')

// Session-store pool markers (app/middleware/session-store-policy.ts): a
// session that logged in is kept in the established pool. Logging out
// (/reauth, /clear-credentials) drops them, so the session goes back to the
// provisional pool and frees its client's established slots.
const LOGIN_MARKER_KEYS = [SESSION_LOGIN_VERIFIED_KEY, SESSION_LOGIN_CLIENT_KEY] as const

/** The session keys that hold the auth state */
export const AUTH_SESSION_KEYS = [
  'sshCredentials',
  'usedBasicAuth',
  'authMethod',
  'authFailed',
  'sshHost',
  'sshPort',
  'sshterm'
] as const

/** Env vars from a Basic Auth or POST login; cleared with the slice on /reauth */
const ENV_VARS_KEY = 'envVars'

const POST_METHOD = 'POST'
const CONFIG_SOURCE = 'config'

type SessionRecord = Record<string, unknown>

const isRecord = (value: unknown): value is SessionRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readOwn = (record: SessionRecord, key: string): unknown =>
  Object.hasOwn(record, key) ? Reflect.get(record, key) : undefined

const logInvalidTerm = (): void => {
  debug('Ignoring invalid stored term, using config.ssh.term')
}

const readMethod = (session: SessionRecord): StoredLogin['method'] | null => {
  if (readOwn(session, 'usedBasicAuth') === true) {
    return 'basicAuth'
  }
  return readOwn(session, 'authMethod') === POST_METHOD ? 'post' : null
}

const readTarget = (stored: SessionRecord, defaults: SshTargetDefaults): SshTarget | null => {
  const host = readOwn(stored, 'host')
  if (host === undefined || host === null || host === '') {
    return null
  }
  const target = parseSshTarget(
    { host, port: readOwn(stored, 'port'), term: readOwn(stored, 'term') },
    defaults,
    { onInvalidTerm: logInvalidTerm }
  )
  return target.ok ? target.value : null
}

const readLogin = (session: SessionRecord, defaults: SshTargetDefaults): StoredLogin | null => {
  const stored = readOwn(session, 'sshCredentials')
  const method = readMethod(session)
  if (!isRecord(stored) || method === null) {
    return null
  }
  const credentials = parseCredentials(stored)
  if (!credentials.ok) {
    debug('Ignoring malformed credentials stored in the session')
    return null
  }
  return {
    method,
    source: readOwn(stored, 'credentialSource') === CONFIG_SOURCE ? 'config' : 'client',
    credentials: credentials.value,
    target: readTarget(stored, defaults)
  }
}

/**
 * Read the auth state a session holds
 * @param session - the request's session, or undefined when it has none
 * @param defaults - config.ssh.port and config.ssh.term for a stored target
 */
export function readAuthState(session: unknown, defaults: SshTargetDefaults): AuthState {
  if (!isRecord(session)) {
    return EMPTY_AUTH_STATE
  }
  return {
    login: readLogin(session, defaults),
    failed: readOwn(session, 'authFailed') === true
  }
}

const storedCredentials = (login: StoredLogin): SessionRecord => {
  const { credentials, target } = login
  return {
    username: credentials.username,
    ...(credentials.password === undefined ? {} : { password: credentials.password }),
    ...(credentials.privateKey === undefined ? {} : { privateKey: credentials.privateKey }),
    ...(credentials.passphrase === undefined ? {} : { passphrase: credentials.passphrase }),
    host: target?.host ?? null,
    ...(target === null ? {} : { port: target.port, term: target.term }),
    // Keeps server-configured credentials pinned to ssh.host/ssh.port
    ...(login.source === 'config' ? { credentialSource: CONFIG_SOURCE } : {})
  }
}

/**
 * The session fields for an auth state, every slice key included: a key the
 * state leaves out maps to undefined. For comparing with what a session
 * holds (session rotation) and for writing it. `usedBasicAuth` is always
 * written, so a session that withheld or lost its login is still stored.
 * @pure
 */
export function authSessionFields(state: AuthState): Readonly<SessionRecord> {
  const { login } = state
  const postTarget = login?.method === 'post' ? login.target : null
  return {
    sshCredentials: login === null ? undefined : storedCredentials(login),
    usedBasicAuth: login?.method === 'basicAuth',
    authMethod: login?.method === 'post' ? POST_METHOD : undefined,
    authFailed: state.failed ? true : undefined,
    sshHost: postTarget?.host,
    sshPort: postTarget?.port,
    sshterm: postTarget?.term
  }
}

/** Write an auth state into a session */
export function writeAuthState(session: SessionRecord, state: AuthState): void {
  for (const [key, value] of Object.entries(authSessionFields(state))) {
    if (value === undefined) {
      Reflect.deleteProperty(session, key)
    } else {
      Reflect.set(session, key, value)
    }
  }
}

/**
 * Apply an event to the auth state the session holds, in place. For a
 * session no one else can be writing to (just created or regenerated), or
 * inside a reload-apply-save.
 */
export function applyAuthEvent(
  session: SessionRecord,
  event: AuthEvent,
  defaults: SshTargetDefaults
): AuthState {
  const next = nextAuthState(readAuthState(session, defaults), event)
  writeAuthState(session, next)
  return next
}

/** The auth state the session would hold after an event, without writing it */
export function previewAuthEvent(
  session: unknown,
  event: AuthEvent,
  defaults: SshTargetDefaults
): AuthState {
  return nextAuthState(readAuthState(session, defaults), event)
}

/**
 * Start the session's auth over (/reauth, /clear-credentials): the
 * `reauthRequested` state (no login, no failure), written as no slice keys
 * at all; no env vars, so env vars from one Basic Auth login don't carry
 * over to the next user of the session; and no login markers, so the
 * session is no longer kept as an established one.
 */
export function resetAuthSession(session: SessionRecord, defaults: SshTargetDefaults): void {
  const next = applyAuthEvent(session, { type: 'reauthRequested' }, defaults)
  if (next.login === null && !next.failed) {
    for (const key of [...AUTH_SESSION_KEYS, ENV_VARS_KEY, ...LOGIN_MARKER_KEYS]) {
      Reflect.deleteProperty(session, key)
    }
  }
}

/**
 * Persist an auth event from a socket handler: applied to the socket's copy
 * at once, then reload, apply, save in the background, so an HTTP request
 * that changed the session meanwhile is not undone. `also` runs with it for
 * keys outside the slice; it must be idempotent, like the event.
 */
export function persistSocketAuthEvent(
  request: SocketSessionRequest,
  event: AuthEvent,
  defaults: SshTargetDefaults,
  deps: SocketSessionWriteDeps,
  also?: (session: SocketSessionData) => void
): Promise<void> {
  return writeSocketSession(
    request,
    (session) => {
      applyAuthEvent(session, event, defaults)
      also?.(session)
    },
    deps
  )
}

/**
 * What {@link persistRequestAuthEvent} did: `written` (reloaded, applied,
 * saved; or applied in place to a session that has no store), `unchanged`
 * (the event changes nothing in an empty auth state, so no session is
 * created or saved), `missing` (the store no longer holds the session) or
 * `store-error` (the store failed to reload it). On the last two nothing
 * is applied, so the request's stale copy is never saved.
 */
export type RequestAuthWrite = 'written' | 'unchanged' | 'missing' | 'store-error'

const currentSession = (request: SocketSessionRequest): SocketSessionData | undefined =>
  request.session

const isEmptyAuthState = (state: AuthState): boolean => state.login === null && !state.failed

/**
 * Apply an auth event from an HTTP route: reload the session from the
 * store, apply, save. A socket may have written since express-session
 * loaded the request's copy (an SSH login failed); applying to that copy
 * and saving it would undo the write.
 */
export async function persistRequestAuthEvent(
  request: SocketSessionRequest,
  event: AuthEvent,
  defaults: SshTargetDefaults,
  deps: SocketSessionWriteDeps
): Promise<RequestAuthWrite> {
  const before = readAuthState(request.session, defaults)
  // An anonymous request (e.g. GET /ssh/force-reconnect without a cookie)
  // must not create a session: an empty state that stays empty is no write
  if (request.session === undefined || (isEmptyAuthState(before) && isEmptyAuthState(nextAuthState(before, event)))) {
    return 'unchanged'
  }

  const failedStages: SocketSessionWriteStage[] = []
  await reloadRequestSession(request, {
    onError: (stage, error) => {
      failedStages.push(stage)
      deps.onError(stage, error)
    }
  })
  const failed = failedStages[0]
  if (failed !== undefined) {
    return failed === 'missing' ? 'missing' : 'store-error'
  }
  // reload() replaced request.session with the store's copy; a session
  // without a store (no reload method) is applied in place
  const session = currentSession(request)
  if (session === undefined) {
    return 'unchanged'
  }
  applyAuthEvent(session, event, defaults)
  await saveRequestSession(request, deps)
  return 'written'
}
