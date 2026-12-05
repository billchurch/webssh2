// app/middleware/session-rotation.ts
// Adapter: give the request's session a new id before a route stores
// credentials in it (app/security/session-rotation.ts).

import type { Request } from 'express'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import { createNamespacedDebug } from '../logger.js'
import { needsSessionRotation } from '../security/session-rotation.js'
import type { AuthEvent } from '../auth/auth-session.js'
import type { SshTargetDefaults } from '../validation/ssh-target.js'
import {
  applyAuthEvent,
  authSessionFields,
  previewAuthEvent
} from '../auth/auth-session-adapter.js'

const debug = createNamespacedDebug('middleware:session-rotation')

type RegenerableSession = Record<string, unknown> & {
  regenerate?: (callback: (error?: unknown) => void) => void
}

// Read through unknown: Express types req.session as always present
type SessionRequest = { session?: RegenerableSession }

/** Why the session could not be given a new id. */
export type SessionRotationError = 'no-session' | 'store-error'

/**
 * Regenerate the request's session when the credentials about to be stored
 * are not the ones it already holds. The old session is destroyed in the
 * store, and `req.session` becomes a new, empty session with a new id; the
 * caller then stores the credentials in `req.session`. Nothing of the old
 * session is carried over, so its socket handshake token is gone too and
 * the page served next gets a new one.
 * @param req - the request whose session is about to receive credentials
 * @param incoming - the session fields the caller is about to store
 * @returns ok(true) when the session was regenerated, ok(false) when it
 *   already held these credentials and was kept
 */
export function rotateSessionForCredentials(
  req: Request,
  incoming: Readonly<Record<string, unknown>>
): Promise<Result<boolean, SessionRotationError>> {
  const { session } = req as unknown as SessionRequest
  if (session === undefined || typeof session.regenerate !== 'function') {
    return Promise.resolve(err('no-session'))
  }
  if (!needsSessionRotation(session, incoming)) {
    debug('Session already holds these credentials; keeping its id')
    return Promise.resolve(ok(false))
  }
  const regenerate = session.regenerate
  return new Promise((resolve) => {
    regenerate.call(session, (error?: unknown) => {
      if (error !== undefined && error !== null) {
        debug('Session regeneration failed: %O', error)
        resolve(err('store-error'))
        return
      }
      debug('Session regenerated before storing credentials')
      resolve(ok(true))
    })
  })
}

/**
 * Store a login an HTTP route received (Basic Auth or a POST) in a session
 * with a new id, unless the session already holds exactly these
 * credentials. A session id issued before login must not carry the login.
 * @returns false when the session could not be given a new id; nothing was
 *   stored then, and the caller answers with a server error
 */
export async function storeLoginInSession(
  req: Request,
  event: AuthEvent,
  defaults: SshTargetDefaults
): Promise<boolean> {
  const current = (req as unknown as SessionRequest).session
  const incoming = authSessionFields(previewAuthEvent(current, event, defaults))
  const rotation = await rotateSessionForCredentials(req, incoming)
  if (!rotation.ok && rotation.error === 'store-error') {
    return false
  }
  // Regeneration replaced req.session with the new, empty session
  const session = (req as unknown as SessionRequest).session
  if (session !== undefined) {
    applyAuthEvent(session, event, defaults)
  }
  return true
}
