// app/security/socket-token.ts
// Socket.IO handshake tokens.
//
// The gateway puts a token in the page's inert config block (ADR 0005), and
// the bundled client sends it back in the Socket.IO `auth` payload. A page
// on another origin can make the browser send the session cookie, but the
// same-origin policy stops it from reading the gateway's page, so it cannot
// know the token.
//
// A token is `v1.<issued>.<nonce>.<mac>`: 256 random bits and an HMAC under
// the session secret. When the page's session holds data (credentials,
// options), the token is also stored in it, and a socket whose session
// holds data is accepted only with exactly that token. A socket whose
// session is empty (an anonymous page, or a browser that withheld the
// cookie, as in a cross-site iframe) is accepted with any unexpired token
// this server signed: there is nothing of the visitor's in that session to
// take. Signing instead of storing keeps an anonymous page view from
// allocating a session (saveUninitialized is false).

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'

/** 256 bits of randomness per token. */
export const SOCKET_TOKEN_NONCE_BYTES = 32

const TOKEN_VERSION = 'v1'

/** Domain separation: this MAC is never confused with a cookie signature. */
const MAC_CONTEXT = 'webssh2 socket handshake token v1\n'

/** Longest token that is looked at all. */
const MAX_TOKEN_LENGTH = 160

const TOKEN_PATTERN = /^[\w.-]+$/
const BASE36 = 36
const MS_PER_SECOND = 1000

export type SocketTokenAcceptStep = 'session-token' | 'signed-token'

export type SocketTokenRejectStep =
  | 'missing-token'
  | 'no-session-token'
  | 'token-mismatch'
  | 'token-expired'

export type RandomBytes = (size: number) => Buffer

/** What the server knows when it checks a presented token. */
export interface SocketTokenContext {
  /** The token stored in the handshake's session, if any. */
  readonly sessionToken: unknown
  /** The handshake's session holds data (it was stored, with a cookie). */
  readonly sessionHasData: boolean
  /** The session secret, the signing key. Without it only session tokens work. */
  readonly secret: string | undefined
  readonly nowMs: number
  /** Signed tokens older than this are refused on an empty session. */
  readonly maxAgeMs: number
}

/** True for a string that could be a token: bounded length, URL-safe characters. */
export function isWellFormedSocketToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TOKEN_LENGTH &&
    TOKEN_PATTERN.test(value)
  )
}

/** Constant-time comparison: both sides are hashed to equal length first. */
function tokensEqual(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

function mac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(`${MAC_CONTEXT}${payload}`).digest('base64url')
}

/**
 * A new token, signed with the session secret.
 * @param secret - the session secret
 * @param nowMs - issue time
 */
export function issueSocketToken(
  secret: string,
  nowMs: number,
  random: RandomBytes = randomBytes
): string {
  const issued = Math.floor(nowMs / MS_PER_SECOND).toString(BASE36)
  const nonce = random(SOCKET_TOKEN_NONCE_BYTES).toString('base64url')
  const payload = `${TOKEN_VERSION}.${issued}.${nonce}`
  return `${payload}.${mac(secret, payload)}`
}

function verifySignedToken(
  presented: string,
  context: SocketTokenContext
): Result<SocketTokenAcceptStep, SocketTokenRejectStep> {
  const parts = presented.split('.')
  const [version, issued, nonce, signature] = parts
  if (
    context.secret === undefined ||
    parts.length !== 4 ||
    version !== TOKEN_VERSION ||
    issued === undefined ||
    nonce === undefined ||
    signature === undefined
  ) {
    return err('token-mismatch')
  }
  if (!tokensEqual(signature, mac(context.secret, `${version}.${issued}.${nonce}`))) {
    return err('token-mismatch')
  }
  const age = context.nowMs - Number.parseInt(issued, BASE36) * MS_PER_SECOND
  if (!Number.isFinite(age) || age < 0 || age > context.maxAgeMs) {
    return err('token-expired')
  }
  return ok('signed-token')
}

/**
 * Check a presented handshake token:
 *
 * 1. Not a token at all: `missing-token`.
 * 2. The session has a token: the presented one must be exactly it.
 * 3. The session holds data but no token: refuse (`no-session-token`).
 * 4. The session is empty: any unexpired token signed by this server.
 * @pure
 */
export function verifySocketToken(
  presented: unknown,
  context: SocketTokenContext
): Result<SocketTokenAcceptStep, SocketTokenRejectStep> {
  if (!isWellFormedSocketToken(presented)) {
    return err('missing-token')
  }
  if (isWellFormedSocketToken(context.sessionToken)) {
    return tokensEqual(presented, context.sessionToken) ? ok('session-token') : err('token-mismatch')
  }
  if (context.sessionHasData) {
    return err('no-session-token')
  }
  return verifySignedToken(presented, context)
}
