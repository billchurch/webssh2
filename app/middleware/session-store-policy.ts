// app/middleware/session-store-policy.ts
// Pure decisions for the in-memory session store: which pool a session
// belongs to, how long it may live, and whether it may be stored at all.

import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import { SESSION_STORE_LIMITS } from '../constants/core.js'
import { clientKeyFor, networkKeyFor } from '../utils/client-key.js'

export { clientKeyFor } from '../utils/client-key.js'

/**
 * `established`: an SSH login has succeeded on a socket using this session.
 * `provisional`: anything else, such as credentials that were posted or sent
 * with Basic Auth but not yet used. Provisional sessions cost nothing to
 * create, so they get a smaller pool and a short lifetime.
 */
export type SessionTier = 'established' | 'provisional'

/** Session key set by the socket after a successful SSH login */
export const SESSION_LOGIN_VERIFIED_KEY = 'sshLoginVerified'

/**
 * Session key the socket sets with the login: the client address that
 * logged in (resolved with `http.trustProxy`), for the per-client cap
 */
export const SESSION_LOGIN_CLIENT_KEY = 'sshLoginClient'

export interface SessionStoreLimits {
  readonly maxEstablishedSessions: number
  readonly maxEstablishedBytes: number
  readonly maxProvisionalSessions: number
  readonly maxProvisionalBytes: number
  readonly maxSessionBytes: number
  readonly provisionalTtlMs: number
  /** Established sessions one client address may hold */
  readonly maxEstablishedPerClient: number
  /** Total size of one client address's established sessions */
  readonly maxEstablishedBytesPerClient: number
  /** Established sessions one network (IPv4 /24, IPv6 /48) may hold */
  readonly maxEstablishedPerNetwork: number
  /** Total size of one network's established sessions */
  readonly maxEstablishedBytesPerNetwork: number
}

export const DEFAULT_SESSION_STORE_LIMITS: SessionStoreLimits = {
  maxEstablishedSessions: SESSION_STORE_LIMITS.MAX_ESTABLISHED_SESSIONS,
  maxEstablishedBytes: SESSION_STORE_LIMITS.MAX_ESTABLISHED_BYTES,
  maxProvisionalSessions: SESSION_STORE_LIMITS.MAX_PROVISIONAL_SESSIONS,
  maxProvisionalBytes: SESSION_STORE_LIMITS.MAX_PROVISIONAL_BYTES,
  maxSessionBytes: SESSION_STORE_LIMITS.MAX_SESSION_BYTES,
  provisionalTtlMs: SESSION_STORE_LIMITS.PROVISIONAL_TTL_MS,
  maxEstablishedPerClient: SESSION_STORE_LIMITS.MAX_ESTABLISHED_PER_CLIENT,
  maxEstablishedBytesPerClient: SESSION_STORE_LIMITS.MAX_ESTABLISHED_BYTES_PER_CLIENT,
  maxEstablishedPerNetwork: SESSION_STORE_LIMITS.MAX_ESTABLISHED_PER_NETWORK,
  maxEstablishedBytesPerNetwork: SESSION_STORE_LIMITS.MAX_ESTABLISHED_BYTES_PER_NETWORK,
}

/** Where and until when a session is stored */
export interface SessionPlacement {
  readonly tier: SessionTier
  readonly expiresAt: number | null
  readonly bytes: number
  /** The client address that logged in, for established sessions that record one */
  readonly client: string | null
  /** That address's network (IPv4 /24, IPv6 /48) */
  readonly network: string | null
}

export interface SessionTooLarge {
  readonly reason: 'too-large'
  readonly bytes: number
  readonly limit: number
}

export interface PlacementInput {
  /** The session data, as passed to the store */
  readonly data: unknown
  /** Size of the serialised session in bytes */
  readonly bytes: number
  /** Expiry from the session cookie, or null when it has none */
  readonly cookieExpiresAt: number | null
  readonly now: number
}

/**
 * Classify a session by its contents. Only the socket sets the login marker,
 * after a successful SSH login; no request parameter can.
 */
export function classifySession(data: unknown): SessionTier {
  if (typeof data !== 'object' || data === null) {
    return 'provisional'
  }
  const marker: unknown = Reflect.get(data, SESSION_LOGIN_VERIFIED_KEY)
  return marker === true ? 'established' : 'provisional'
}

/**
 * Expiry for a session in a tier. A provisional session lives at most
 * `provisionalTtlMs`, and never longer than its cookie.
 */
export function computeTierExpiry(
  tier: SessionTier,
  cookieExpiresAt: number | null,
  now: number,
  limits: SessionStoreLimits
): number | null {
  if (tier === 'established') {
    return cookieExpiresAt
  }
  const provisionalExpiry = now + limits.provisionalTtlMs
  return cookieExpiresAt === null ? provisionalExpiry : Math.min(cookieExpiresAt, provisionalExpiry)
}

/**
 * Decide where a session is stored and until when, or refuse a session that
 * is larger than `maxSessionBytes`.
 */
export function placeSession(
  input: PlacementInput,
  limits: SessionStoreLimits
): Result<SessionPlacement, SessionTooLarge> {
  if (input.bytes > limits.maxSessionBytes) {
    return err({ reason: 'too-large', bytes: input.bytes, limit: limits.maxSessionBytes })
  }
  const tier = classifySession(input.data)
  return ok({
    tier,
    expiresAt: computeTierExpiry(tier, input.cookieExpiresAt, input.now, limits),
    bytes: input.bytes,
    client: tier === 'established' ? readLoginClient(input.data) : null,
    network: tier === 'established' ? readLoginNetwork(input.data) : null,
  })
}

function readLoginAddress(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const client: unknown = Reflect.get(data, SESSION_LOGIN_CLIENT_KEY)
  return typeof client === 'string' && client !== '' ? client : null
}

/** The client recorded with the login, as its per-client key, or null */
export function readLoginClient(data: unknown): string | null {
  const address = readLoginAddress(data)
  return address === null ? null : clientKeyFor(address)
}

/** The network of the client recorded with the login, or null */
export function readLoginNetwork(data: unknown): string | null {
  const address = readLoginAddress(data)
  return address === null ? null : networkKeyFor(address)
}


/** Count and size limits of one tier's pool */
export interface PoolLimits {
  readonly maxCount: number
  readonly maxBytes: number
}

export function poolLimitsFor(tier: SessionTier, limits: SessionStoreLimits): PoolLimits {
  return tier === 'established'
    ? { maxCount: limits.maxEstablishedSessions, maxBytes: limits.maxEstablishedBytes }
    : { maxCount: limits.maxProvisionalSessions, maxBytes: limits.maxProvisionalBytes }
}

/** True while a pool holds more than its limits allow */
export function isPoolOverLimit(count: number, bytes: number, limits: PoolLimits): boolean {
  return count > limits.maxCount || bytes > limits.maxBytes
}

/**
 * Per-client limits of a pool, or null when it has none. Only established
 * sessions carry a client: one client logging in to a server of its own
 * many times can then only push out its own sessions.
 */
export function clientLimitsFor(tier: SessionTier, limits: SessionStoreLimits): PoolLimits | null {
  return tier === 'established'
    ? { maxCount: limits.maxEstablishedPerClient, maxBytes: limits.maxEstablishedBytesPerClient }
    : null
}

/** Per-network limits of a pool (IPv4 /24, IPv6 /48), or null when it has none */
export function networkLimitsFor(tier: SessionTier, limits: SessionStoreLimits): PoolLimits | null {
  return tier === 'established'
    ? { maxCount: limits.maxEstablishedPerNetwork, maxBytes: limits.maxEstablishedBytesPerNetwork }
    : null
}

const atLeastOne = (value: number | undefined, fallback: number): number =>
  Math.max(1, value ?? fallback)

/**
 * Resolve store limits from partial options. Each limit is at least 1 so a
 * misconfigured value can't disable the store outright.
 */
export function resolveSessionStoreLimits(
  overrides: Partial<SessionStoreLimits> = {}
): SessionStoreLimits {
  const defaults = DEFAULT_SESSION_STORE_LIMITS
  return {
    maxEstablishedSessions: atLeastOne(
      overrides.maxEstablishedSessions,
      defaults.maxEstablishedSessions
    ),
    maxEstablishedBytes: atLeastOne(overrides.maxEstablishedBytes, defaults.maxEstablishedBytes),
    maxProvisionalSessions: atLeastOne(
      overrides.maxProvisionalSessions,
      defaults.maxProvisionalSessions
    ),
    maxProvisionalBytes: atLeastOne(overrides.maxProvisionalBytes, defaults.maxProvisionalBytes),
    maxSessionBytes: atLeastOne(overrides.maxSessionBytes, defaults.maxSessionBytes),
    provisionalTtlMs: atLeastOne(overrides.provisionalTtlMs, defaults.provisionalTtlMs),
    maxEstablishedPerClient: atLeastOne(
      overrides.maxEstablishedPerClient,
      defaults.maxEstablishedPerClient
    ),
    maxEstablishedBytesPerClient: atLeastOne(
      overrides.maxEstablishedBytesPerClient,
      defaults.maxEstablishedBytesPerClient
    ),
    maxEstablishedPerNetwork: atLeastOne(
      overrides.maxEstablishedPerNetwork,
      defaults.maxEstablishedPerNetwork
    ),
    maxEstablishedBytesPerNetwork: atLeastOne(
      overrides.maxEstablishedBytesPerNetwork,
      defaults.maxEstablishedBytesPerNetwork
    ),
  }
}
