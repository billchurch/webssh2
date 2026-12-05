/**
 * A socket's session slot (app/services/session-capacity.ts): checked
 * before a login starts, taken only once the login has succeeded, kept
 * across a re-login and given back when the socket closes.
 *
 * @module socket/adapters/session-slot
 */

import type { SessionRefusal } from '../../services/session-capacity.js'
import type { Result } from '../../types/result.js'
import { ok } from '../../utils/result.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { emitSocketLog } from '../../logging/socket-logger.js'
import { budgetOwnerOf, type AdapterContext } from './service-socket-shared.js'
import { perClientCapApplies } from './connection-admission.js'

export const SESSION_LIMIT_MESSAGE = 'Server busy: session limit reached, try again shortly'
export const SESSION_CLIENT_LIMIT_MESSAGE = 'Server busy: session limit reached for your address'

/** The TCP peer of the socket (the proxy, when there is one) */
function peerAddressOf(context: AdapterContext): string | null {
  const request: unknown = Reflect.get(context.socket, 'request')
  const tcp: unknown = typeof request === 'object' && request !== null ? Reflect.get(request, 'socket') : null
  const address: unknown = typeof tcp === 'object' && tcp !== null ? Reflect.get(tcp, 'remoteAddress') : null
  return typeof address === 'string' && address !== '' ? address : null
}

/** Who the slot is counted for, and whether the per-address cap applies */
function slotOwner(context: AdapterContext): { readonly key: string; readonly perClient: boolean } {
  const peer = peerAddressOf(context)
  return {
    key: budgetOwnerOf(context),
    perClient: peer === null || perClientCapApplies(peer, context.config.http.trustProxy)
  }
}

/** Whether this socket could take a slot now (it may already hold one) */
export function checkSessionSlot(context: AdapterContext): Result<void, SessionRefusal> {
  const slots = context.services.sessionSlots
  if (slots === undefined || context.state.sessionSlot !== null) {
    return ok(undefined)
  }
  const owner = slotOwner(context)
  return slots.check(owner.key, owner.perClient)
}

/** Take the slot for a login that succeeded; kept when the socket holds one */
export function takeSessionSlot(context: AdapterContext): Result<void, SessionRefusal> {
  const slots = context.services.sessionSlots
  if (slots === undefined || context.state.sessionSlot !== null) {
    return ok(undefined)
  }
  const owner = slotOwner(context)
  const slot = slots.acquire(owner.key, owner.perClient)
  if (!slot.ok) {
    return slot
  }
  context.state.sessionSlot = slot.value
  return ok(undefined)
}

/** Refuse the login: tell the client, and log once per interval */
export function refuseForSessionLimit(context: AdapterContext, refusal: SessionRefusal): void {
  const slots = context.services.sessionSlots
  const refused = slots?.noteRefused(refusal, Date.now()) ?? null
  if (refused !== null) {
    emitSocketLog(context, 'warn', 'socket_limit', 'Login refused: session limit reached', {
      status: 'failure',
      reason: refusal === 'sessions' ? 'Every session slot is taken' : 'This client address holds its most sessions',
      data: {
        limit: refusal,
        refused,
        max_sessions: slots?.capacity ?? 0,
        max_sessions_per_client: slots?.perClientCapacity ?? 0
      }
    })
  }
  context.socket.emit(SOCKET_EVENTS.AUTHENTICATION, {
    action: 'auth_result',
    success: false,
    message: refusal === 'sessions' ? SESSION_LIMIT_MESSAGE : SESSION_CLIENT_LIMIT_MESSAGE
  })
}
