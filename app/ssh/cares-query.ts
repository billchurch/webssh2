// app/ssh/cares-query.ts
// Resolve a name's A and AAAA records with c-ares (dns.promises.Resolver).
//
// c-ares talks to the name servers itself, on the event loop, so a query
// that never gets an answer holds no thread of libuv's pool, and it can be
// cancelled. It does not read /etc/hosts or nsswitch: a name it reports as
// not existing is retried by the caller with dns.lookup
// (app/ssh/bounded-resolver.ts).

import { promises as dnsPromises, getDefaultResultOrder } from 'node:dns'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'

/** c-ares codes for "this name has no such record". */
const NOT_FOUND_CODES: ReadonlySet<string> = new Set(['ENOTFOUND', 'ENODATA'])

export interface CaresQueryOptions {
  /** Timeout of one attempt, in ms */
  readonly attemptTimeoutMs: number
  /** Attempts per name server */
  readonly tries: number
  /** Name servers to ask instead of the system's (tests) */
  readonly servers?: readonly string[]
}

/** Why c-ares gave no address. */
export type CaresFailure =
  | { readonly kind: 'not-found' }
  | { readonly kind: 'error'; readonly error: Error }

export interface CaresQuery {
  readonly result: Promise<Result<string[], CaresFailure>>
  /** Stops the query; `result` then settles at once. */
  readonly cancel: () => void
}

export type StartCaresQuery = (hostname: string, options: CaresQueryOptions) => CaresQuery

function codeOf(reason: unknown): string | undefined {
  if (typeof reason !== 'object' || reason === null) {
    return undefined
  }
  const code = (reason as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error('DNS query failed')
}

function combine(
  outcomes: ReadonlyArray<PromiseSettledResult<string[]>>,
  ipv6First: boolean
): Result<string[], CaresFailure> {
  const [ipv4, ipv6] = outcomes
  const v4 = ipv4?.status === 'fulfilled' ? ipv4.value : []
  const v6 = ipv6?.status === 'fulfilled' ? ipv6.value : []
  const addresses = ipv6First ? [...v6, ...v4] : [...v4, ...v6]
  if (addresses.length > 0) {
    return ok(addresses)
  }
  const failures = outcomes.filter(
    (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
  )
  const other = failures.find((outcome) => !NOT_FOUND_CODES.has(codeOf(outcome.reason) ?? ''))
  if (other === undefined) {
    return err({ kind: 'not-found' })
  }
  return err({ kind: 'error', error: toError(other.reason) })
}

/**
 * Start an A and an AAAA query for a name. Addresses come back IPv4 first,
 * unless Node's default result order is `ipv6first`.
 */
export const startCaresQuery: StartCaresQuery = (hostname, options) => {
  const resolver = new dnsPromises.Resolver({
    timeout: options.attemptTimeoutMs,
    tries: options.tries
  })
  if (options.servers !== undefined) {
    resolver.setServers([...options.servers])
  }
  const result = Promise.allSettled([
    resolver.resolve4(hostname),
    resolver.resolve6(hostname)
  ]).then((outcomes) => combine(outcomes, getDefaultResultOrder() === 'ipv6first'))
  return {
    result,
    cancel: () => {
      resolver.cancel()
    }
  }
}
