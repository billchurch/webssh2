// app/socket/adapters/socket-session-write.ts
// Persist session writes made from socket.io handlers. The reload and save
// helpers also serve the HTTP auth middleware (app/auth/auth-session-adapter.ts).
//
// express-session saves only from its wrapped `res.end`, and the session
// middleware runs at namespace CONNECT, after the handshake response has
// ended. A socket-side write therefore never reaches the store unless it is
// saved explicitly. The store keeps serialised copies, so the socket's
// in-memory session is also stale: it is reloaded before the write so an
// HTTP request that changed the session meanwhile (/clear-credentials,
// /reauth) is not undone by the save.

export type SocketSessionData = Record<string, unknown>

export type SocketSessionMutation = (session: SocketSessionData) => void

/**
 * Where a write stopped: `missing` when the store has no such session
 * (expected for a socket whose session was never stored), `reload` or
 * `save` when the store failed, `mutate` when the change itself threw.
 */
export type SocketSessionWriteStage = 'missing' | 'reload' | 'save' | 'mutate'

// express-session's Session#reload reports a session absent from the store
// with this message (express-session 1.x, lib/session/session.js). If it is
// ever reworded, a missing session is reported as `reload` instead: logged
// louder, still never recreated.
const SESSION_NOT_FOUND_MESSAGE = 'failed to load session'

export interface SocketSessionRequest {
  session?: SocketSessionData
}

export interface SocketSessionWriteDeps {
  /** Called with the failing stage and its error; must not throw. */
  readonly onError: (stage: SocketSessionWriteStage, error: unknown) => void
}

type SessionCallbackMethod = (callback: (error?: unknown) => void) => void

// One write at a time per socket request, in the order they were made, so
// an earlier reload can't replace the session under a later write.
const pendingWrites = new WeakMap<object, Promise<void>>()

const getCallbackMethod = (
  session: SocketSessionData,
  name: 'reload' | 'save'
): SessionCallbackMethod | null => {
  const method = name === 'reload' ? session['reload'] : session['save']
  return typeof method === 'function' ? (method as SessionCallbackMethod) : null
}

const callSessionMethod = (
  session: SocketSessionData,
  method: SessionCallbackMethod
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    method.call(session, (error?: unknown) => {
      if (error === undefined || error === null) {
        resolve()
        return
      }
      reject(error instanceof Error ? error : new Error('Session store error'))
    })
  })

const reportError = (
  deps: SocketSessionWriteDeps,
  stage: SocketSessionWriteStage,
  error: unknown
): void => {
  try {
    deps.onError(stage, error)
  } catch {
    // Error reporting must never break the socket handler
  }
}

// Reload the session from the store. False when it can't be reloaded: the
// session is gone from the store (expired, destroyed or never stored), and
// saving now would recreate it, so the caller leaves the store alone.
const reloadSession = async (
  session: SocketSessionData,
  deps: SocketSessionWriteDeps
): Promise<boolean> => {
  const reload = getCallbackMethod(session, 'reload')
  if (reload === null) {
    return false
  }

  try {
    await callSessionMethod(session, reload)
    return true
  } catch (error) {
    const missing = error instanceof Error && error.message === SESSION_NOT_FOUND_MESSAGE
    reportError(deps, missing ? 'missing' : 'reload', error)
    return false
  }
}

/**
 * Reload the request's session from the store, so a change is applied to
 * the store's copy instead of a stale one. `request.session` is replaced by
 * the fresh copy. False when it could not be reloaded (reported through
 * `deps.onError`, with `missing` for a session the store does not hold); the
 * request keeps its own copy then.
 */
export async function reloadRequestSession(
  request: SocketSessionRequest,
  deps: SocketSessionWriteDeps
): Promise<boolean> {
  const current = request.session
  return current !== undefined && (await reloadSession(current, deps))
}

/**
 * Save the request's session to the store. Store errors go to
 * `deps.onError` as `save`; the returned promise always resolves.
 */
export async function saveRequestSession(
  request: SocketSessionRequest,
  deps: SocketSessionWriteDeps
): Promise<void> {
  const current = request.session
  const save = current === undefined ? null : getCallbackMethod(current, 'save')
  if (current === undefined || save === null) {
    return
  }
  try {
    await callSessionMethod(current, save)
  } catch (error) {
    reportError(deps, 'save', error)
  }
}

const persist = async (
  request: SocketSessionRequest,
  mutate: SocketSessionMutation,
  deps: SocketSessionWriteDeps
): Promise<void> => {
  const current = request.session
  if (current === undefined || !(await reloadSession(current, deps))) {
    return
  }

  // reload() replaces request.session with a fresh copy from the store
  const fresh = request.session
  if (fresh === undefined) {
    return
  }
  mutate(fresh)
  await saveRequestSession(request, deps)
}

/**
 * Apply a session write made in a socket handler and persist it.
 *
 * The change is applied to the socket's session at once, so the socket sees
 * it immediately. It is then persisted in the background: reload the session
 * from the store, apply the change again, save. Errors go to `deps.onError`;
 * the returned promise always resolves.
 */
export function writeSocketSession(
  request: SocketSessionRequest,
  mutate: SocketSessionMutation,
  deps: SocketSessionWriteDeps
): Promise<void> {
  const current = request.session
  if (current === undefined) {
    return Promise.resolve()
  }
  try {
    mutate(current)
  } catch (error) {
    reportError(deps, 'mutate', error)
    return Promise.resolve()
  }

  const previous = pendingWrites.get(request) ?? Promise.resolve()
  const next = previous.then(() => persist(request, mutate, deps)).catch((error: unknown) => {
    // persist reports store errors itself; this catches a mutation that
    // throws on the reloaded copy
    reportError(deps, 'mutate', error)
  })
  pendingWrites.set(request, next)
  return next
}
