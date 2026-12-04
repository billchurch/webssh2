// app/security/socket-origin.ts
// Pure decision for Socket.IO handshakes (SSH and telnet servers).
//
// Socket.IO's `cors` option only adds CORS headers to HTTP long-polling
// responses; browsers do not apply CORS to a WebSocket upgrade. So every
// browser handshake must either come from an origin listed in
// `http.origins` or present the token that the gateway put in its own page
// (app/security/socket-token.ts). The gateway's own origin is
// not derived from Host or X-Forwarded-* headers: proxies forward them
// inconsistently (often without the port), so the token stands in for it.
//
// Two stages, because they see different data:
// - classifySocketOrigin runs in engine.io's `allowRequest` on the HTTP
//   handshake (headers only) and refuses what can never be valid.
// - evaluateSocketHandshake runs in the namespace middleware, where the
//   Socket.IO `auth` payload and the session are available.

import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import { isListedOrigin, normalizeAllowedPostOrigin } from './post-origin.js'
import {
  verifySocketToken,
  type SocketTokenAcceptStep,
  type SocketTokenContext,
  type SocketTokenRejectStep
} from './socket-token.js'

/** Outcome of the header-only stage. */
export type SocketOriginClass = 'non-browser' | 'listed-origin' | 'needs-token'

/** Why a handshake was accepted. */
export type SocketHandshakeAcceptStep = 'non-browser' | 'listed-origin' | SocketTokenAcceptStep

/** Why a handshake was refused. */
export type SocketHandshakeRejectStep =
  | 'null-origin'
  | 'malformed-origin'
  | 'unverified-cross-site'
  | SocketTokenRejectStep

export interface SocketHandshakeRejected {
  readonly step: SocketHandshakeRejectStep
}

/** The handshake request headers the decision needs. */
export interface SocketOriginRequest {
  readonly origin: string | undefined
  readonly secFetchSite: string | undefined
  /** Any `Sec-Fetch-*` header is present: only browsers send them. */
  readonly hasFetchMetadata: boolean
}

/** What the namespace middleware adds: the presented token and what to check it against. */
export interface SocketHandshakeRequest extends SocketOriginRequest {
  /** `auth.token` from the Socket.IO CONNECT packet (untrusted). */
  readonly presentedToken: unknown
  readonly token: SocketTokenContext
}

export interface SocketOriginPolicy {
  /** Concrete `http.origins` entries in canonical form; wildcards are dropped. */
  readonly allowedOrigins: readonly string[]
}

const SCHEMES_FOR_BARE_HOST = ['http', 'https'] as const

function normalizedOrUndefined(candidate: string): string | undefined {
  const normalized = normalizeAllowedPostOrigin(candidate)
  return normalized.ok ? normalized.value : undefined
}

function canonicalEntries(entry: string): string[] {
  const trimmed = entry.trim()
  if (trimmed === '' || trimmed.includes('*') || trimmed.toLowerCase() === 'null') {
    return []
  }
  // Legacy `host[:port]` entries name a host for either scheme, as they do
  // for CSP connect-src (app/security/connect-src.ts).
  const candidates = trimmed.includes('://')
    ? [trimmed]
    : SCHEMES_FOR_BARE_HOST.map((scheme) => `${scheme}://${trimmed}`)
  return candidates.flatMap((candidate) => {
    const normalized = normalizedOrUndefined(candidate)
    return normalized === undefined ? [] : [normalized]
  })
}

/**
 * Build the handshake policy from `http.origins`. Wildcard entries (the
 * default `*:*`) and entries that are not an http(s) origin match nothing.
 * @pure
 */
export function buildSocketOriginPolicy(origins: readonly string[]): SocketOriginPolicy {
  return { allowedOrigins: [...new Set(origins.flatMap(canonicalEntries))] }
}

/**
 * Header-only stage, run on the engine.io handshake:
 *
 * 1. No Origin and no `Sec-Fetch-*` header: a non-browser client, which
 *    cannot carry a victim's cookies. Accept.
 * 2. No Origin, `Sec-Fetch-Site` other than `same-origin`: a browser no-cors
 *    request (an `<img>`), never a Socket.IO client. Reject.
 * 3. Origin `null`, or not a bare http(s) origin: reject.
 * 4. Origin listed in `http.origins`: accept.
 * 5. Any other browser request: accept only with the session token.
 * @pure
 */
export function classifySocketOrigin(
  request: SocketOriginRequest,
  policy: SocketOriginPolicy
): Result<SocketOriginClass, SocketHandshakeRejected> {
  if (request.origin === undefined) {
    if (!request.hasFetchMetadata) {
      return ok('non-browser')
    }
    const secFetchSite = request.secFetchSite?.trim().toLowerCase()
    return secFetchSite === 'same-origin'
      ? ok('needs-token')
      : err({ step: 'unverified-cross-site' })
  }

  // Sandboxed frames, data: URLs and some redirects send "null"; it names no site.
  if (request.origin.trim().toLowerCase() === 'null') {
    return err({ step: 'null-origin' })
  }
  const origin = normalizedOrUndefined(request.origin)
  if (origin === undefined) {
    return err({ step: 'malformed-origin' })
  }
  return isListedOrigin(origin, policy.allowedOrigins) ? ok('listed-origin') : ok('needs-token')
}

/**
 * Full decision, run in the namespace middleware before any handler sees
 * the socket: the header-only stage, then the token for browser handshakes
 * that are not from a listed origin.
 * @pure
 */
export function evaluateSocketHandshake(
  request: SocketHandshakeRequest,
  policy: SocketOriginPolicy
): Result<SocketHandshakeAcceptStep, SocketHandshakeRejected> {
  const origin = classifySocketOrigin(request, policy)
  if (!origin.ok) {
    return origin
  }
  if (origin.value !== 'needs-token') {
    return ok(origin.value)
  }
  const token = verifySocketToken(request.presentedToken, request.token)
  return token.ok ? ok(token.value) : err({ step: token.error })
}
