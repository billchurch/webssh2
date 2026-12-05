// app/ssh/bounded-resolver.ts
// Bounded name resolution for login targets.
//
// A name is resolved with c-ares (app/ssh/cares-query.ts): queries run on
// the event loop, not on libuv's thread pool, and are cancelled at the
// deadline, so slow names cost a slot only while someone waits for them.
// The hosts file is read first (app/ssh/hosts-file.ts): a name it lists is
// answered from it and asks no resolver. c-ares runs `maxPerClient` queries
// per client (IPv4 address or IPv6 /64) and `maxInFlight` in total; further
// lookups wait in a bounded first-in, first-out queue (CARES_QUEUE_LIMITS).
// A lookup is refused at once only when the queue is full, and gets
// "lookup timed out" when its `timeoutMs` deadline passes, waiting
// included.
//
// c-ares reads neither /etc/hosts nor nsswitch, and its queries do not
// apply the resolv.conf search domains. So single-label names (`sshd-pw`,
// Kubernetes short names) and localhost go straight to the system resolver,
// dns.lookup (getaddrinfo), and so does any name c-ares reports as not
// existing. getaddrinfo runs on libuv's thread pool (on at most half of
// it) and cannot be cancelled, so this path has a budget of its own:
// `fallbackMaxInFlight` lookups in total and 1 per client, each held until
// getaddrinfo returns. A lookup that finds the path busy waits in a
// first-in, first-out queue (at most FALLBACK_QUEUE_LIMITS) until a slot
// frees or its deadline passes; it is refused at once only when the queue
// is full.
//
// IP literals never reach a resolver. The services still resolve once and
// connect to the addresses they got (ADR 0013).

import { isIP, Socket, type LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'
import type { LookupAddress, LookupOptions } from 'node:dns'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import { createNamespacedDebug } from '../logger.js'
import { DNS_DEFAULTS } from '../constants/index.js'
import type { DnsConfig } from '../types/config.js'
import { parseIpv6Segments } from './subnet-entry.js'
import {
  resolveHostname,
  unwrapIpv4Mapped,
  type HostResolver,
  type ResolvedHost
} from './hostname-resolver.js'
import { startCaresQuery, type CaresFailure, type StartCaresQuery } from './cares-query.js'
import {
  createQueuedResolverBudget,
  type QueuedResolverBudget,
  type ReleaseSlot
} from './resolver-budget.js'
import { createHostsFileLookup, type HostsFileLookup } from './hosts-file.js'

const debug = createNamespacedDebug('ssh:bounded-resolver')

/** Node's code for a temporary resolver failure; classified as a DNS error. */
const TEMPORARY_FAILURE_CODE = 'EAI_AGAIN'

/** System resolver lookups one client may have running at once. */
export const FALLBACK_LIMITS = {
  MAX_PER_CLIENT: 1
} as const

/**
 * Lookups that may wait for the system resolver path. The per-client share
 * lets a NAT address or an untrusted proxy log in many users at once.
 */
export const FALLBACK_QUEUE_LIMITS = {
  MAX_QUEUED: 128,
  MAX_PER_CLIENT: 32
} as const

/** Lookups that may wait for a c-ares slot. */
export const CARES_QUEUE_LIMITS = {
  MAX_QUEUED: 256,
  MAX_PER_CLIENT: 32
} as const

/** IPv6 clients are counted per /64: one host usually holds a whole /64. */
const IPV6_CLIENT_PREFIX_SEGMENTS = 4

/** Key for lookups whose client address is unknown; they share one budget. */
export const UNKNOWN_CLIENT = 'unknown'

export interface BoundedResolverOptions extends Partial<DnsConfig> {
  /** c-ares query (tests replace it) */
  readonly startQuery?: StartCaresQuery
  /** Name servers for c-ares instead of the system's (tests) */
  readonly servers?: readonly string[]
  /** The hosts file read before any query (/etc/hosts by default) */
  readonly hostsFile?: string
  /** Replaces the hosts file lookup (tests) */
  readonly hostsLookup?: HostsFileLookup
  /** The getaddrinfo fallback (dns.lookup by default) */
  readonly lookup?: HostResolver
}

/** Resolve a name for one client, within the limits. */
export type BoundedResolver = (
  hostname: string,
  clientKey: string | undefined
) => Promise<Result<ResolvedHost>>

type ResolverFailure = 'busy' | 'timeout'

type CodedError = Error & { code?: unknown; resolverBusy?: true }

function failure(hostname: string, kind: ResolverFailure): Result<ResolvedHost> {
  const reason = kind === 'busy'
    ? 'too many lookups in progress, try again shortly'
    : 'lookup timed out'
  const error: CodedError = new Error(`DNS resolution failed for ${hostname}: ${reason}`)
  error.code = TEMPORARY_FAILURE_CODE
  if (kind === 'busy') {
    error.resolverBusy = true
  }
  return err(error)
}

/**
 * True for a lookup refused because the queue was full. It says nothing
 * about the name (no query was made), so the user may be told to retry.
 * @pure
 */
export function isResolverBusy(error: Error): boolean {
  return (error as CodedError).resolverBusy === true
}

function queryFailure(hostname: string, cause: CaresFailure): Result<ResolvedHost> {
  const notFound = cause.kind === 'not-found'
  const message = notFound ? 'getaddrinfo ENOTFOUND' : cause.error.message
  const error: CodedError = new Error(`DNS resolution failed for ${hostname}: ${message}`)
  error.code = notFound ? 'ENOTFOUND' : (cause.error as CodedError).code
  return err(error)
}

/**
 * The key a client's lookups are counted under: its IPv4 address, the /64
 * of its IPv6 address, or one shared key when the address is unknown.
 * @pure
 */
export function clientKeyOf(address: string | undefined): string {
  if (address === undefined || address === '') {
    return UNKNOWN_CLIENT
  }
  const unwrapped = unwrapIpv4Mapped(address)
  const segments = isIP(unwrapped) === 6 ? parseIpv6Segments(unwrapped) : null
  if (segments === null) {
    return unwrapped
  }
  return `${segments.slice(0, IPV6_CLIENT_PREFIX_SEGMENTS).map((s) => s.toString(16)).join(':')}::/64`
}

/** Settles with `onTimeout()` after `ms`, unless `work` settles first. */
function withDeadline<T>(work: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<T>((settle) => {
    timer = setTimeout(() => {
      settle(onTimeout())
    }, ms)
  })
  return Promise.race([work, deadline]).finally(() => {
    clearTimeout(timer)
  })
}

interface ResolverSettings {
  readonly timeoutMs: number
  readonly attemptTimeoutMs: number
  readonly tries: number
  readonly maxInFlight: number
  readonly maxPerClient: number
  readonly fallbackMaxInFlight: number
}

function settingsOf(options: BoundedResolverOptions): ResolverSettings {
  return {
    timeoutMs: options.timeoutMs ?? DNS_DEFAULTS.TIMEOUT_MS,
    attemptTimeoutMs: options.attemptTimeoutMs ?? DNS_DEFAULTS.ATTEMPT_TIMEOUT_MS,
    tries: options.tries ?? DNS_DEFAULTS.TRIES,
    maxInFlight: options.maxInFlight ?? DNS_DEFAULTS.MAX_IN_FLIGHT,
    maxPerClient: options.maxPerClient ?? DNS_DEFAULTS.MAX_PER_CLIENT,
    fallbackMaxInFlight: options.fallbackMaxInFlight ?? DNS_DEFAULTS.FALLBACK_MAX_IN_FLIGHT
  }
}

/**
 * True for a name c-ares cannot resolve the way the system does: a single
 * label (resolved through the search domains) or localhost.
 * @pure
 */
export function needsSystemResolver(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, '')
  return !name.includes('.') || name === 'localhost' || name.endsWith('.localhost')
}

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error('Failed to resolve hostname')

/** Wait for a slot; a failure result when the queue is full or the deadline passes. */
async function acquireSlot(
  budget: QueuedResolverBudget,
  hostname: string,
  key: string,
  deadline: number
): Promise<ReleaseSlot | Result<ResolvedHost>> {
  const slot = await budget.acquire(key, deadline - Date.now())
  if (slot === 'queue-full') {
    debug('Refusing lookup for %s: the queue is full', hostname)
    return failure(hostname, 'busy')
  }
  if (slot === 'timeout') {
    debug('Lookup for %s timed out in the queue', hostname)
    return failure(hostname, 'timeout')
  }
  return slot
}

/**
 * Create a resolver with its own limits. One per process: the limits are
 * shared by the SSH and telnet services.
 */
export function createBoundedResolver(options: BoundedResolverOptions = {}): BoundedResolver {
  const settings = settingsOf(options)
  const startQuery = options.startQuery ?? startCaresQuery
  const lookup = options.lookup ?? resolveHostname
  const hostsFile = options.hostsLookup ??
    createHostsFileLookup(options.hostsFile === undefined ? {} : { path: options.hostsFile })
  const cares = createQueuedResolverBudget({
    maxInFlight: settings.maxInFlight,
    maxPerClient: settings.maxPerClient,
    maxQueued: CARES_QUEUE_LIMITS.MAX_QUEUED,
    maxQueuedPerClient: CARES_QUEUE_LIMITS.MAX_PER_CLIENT
  })
  const fallback = createQueuedResolverBudget({
    maxInFlight: settings.fallbackMaxInFlight,
    maxPerClient: FALLBACK_LIMITS.MAX_PER_CLIENT,
    maxQueued: FALLBACK_QUEUE_LIMITS.MAX_QUEUED,
    maxQueuedPerClient: FALLBACK_QUEUE_LIMITS.MAX_PER_CLIENT
  })

  /** getaddrinfo: search domains and nsswitch. */
  const resolveWithLookup = async (
    hostname: string,
    key: string,
    deadline: number
  ): Promise<Result<ResolvedHost>> => {
    const slot = await acquireSlot(fallback, hostname, key, deadline)
    if (typeof slot !== 'function') {
      return slot
    }
    // The slot is held until getaddrinfo returns, even after the caller gave up
    const work = lookup(hostname)
      .catch((error: unknown): Result<ResolvedHost> => err(asError(error)))
      .finally(slot)
    return withDeadline(work, Math.max(deadline - Date.now(), 0), () => failure(hostname, 'timeout'))
  }

  const resolveWithCares = async (
    hostname: string,
    key: string,
    deadline: number
  ): Promise<Result<ResolvedHost>> => {
    const release = await acquireSlot(cares, hostname, key, deadline)
    if (typeof release !== 'function') {
      return release
    }
    const query = startQuery(hostname, {
      attemptTimeoutMs: settings.attemptTimeoutMs,
      tries: settings.tries,
      ...(options.servers === undefined ? {} : { servers: options.servers })
    })
    const answer = await withDeadline<Result<string[], CaresFailure> | 'timeout'>(
      query.result.finally(release),
      Math.max(deadline - Date.now(), 0),
      () => {
        // c-ares stops the query at once, so the slot is free now
        query.cancel()
        release()
        return 'timeout'
      }
    )
    if (answer === 'timeout') {
      debug('Lookup for %s timed out after %d ms', hostname, settings.timeoutMs)
      return failure(hostname, 'timeout')
    }
    if (answer.ok) {
      return ok({ hostname, addresses: answer.value })
    }
    if (answer.error.kind === 'not-found') {
      return resolveWithLookup(hostname, key, deadline)
    }
    return queryFailure(hostname, answer.error)
  }

  const resolve = async (hostname: string, clientKey: string | undefined): Promise<Result<ResolvedHost>> => {
    if (isIP(hostname) !== 0) {
      return ok({ hostname, addresses: [hostname] })
    }
    // Files first, as nsswitch's "files dns": a hit asks no resolver
    const hit = hostsFile(hostname)
    const fromHostsFile = hit instanceof Promise ? await hit : hit
    if (fromHostsFile !== undefined && fromHostsFile.length > 0) {
      return ok({ hostname, addresses: [...fromHostsFile] })
    }
    const key = clientKeyOf(clientKey)
    const deadline = Date.now() + settings.timeoutMs
    if (needsSystemResolver(hostname)) {
      return resolveWithLookup(hostname, key, deadline)
    }
    return resolveWithCares(hostname, key, deadline)
  }

  return (hostname, clientKey) =>
    resolve(hostname, clientKey).catch((error: unknown) => err(asError(error)))
}

/** The error a failed lookup reports, as dns.lookup does (`code`). */
type LookupError = Error & { code?: string }

type LookupCallback = (
  error: LookupError | null,
  address: string | LookupAddress[],
  family?: number
) => void

function familyOf(address: string): number {
  return isIP(address)
}

function wantedFamily(options: LookupOptions): number {
  const { family } = options
  if (family === 'IPv4' || family === 4) {
    return 4
  }
  if (family === 'IPv6' || family === 6) {
    return 6
  }
  return 0
}

/**
 * A `lookup` for net.Socket#connect that answers with addresses already
 * resolved, so the transport connects to them (trying each in turn, as Node
 * does for any name) without a second getaddrinfo.
 * @param addresses - the addresses the bounded resolver returned
 */
export function replayLookup(addresses: readonly string[]): LookupFunction {
  const known = addresses
    .filter((address) => familyOf(address) !== 0)
    .map((address): LookupAddress => ({ address, family: familyOf(address) }))
  return (hostname: string, options: LookupOptions, callback: LookupCallback): void => {
    const family = wantedFamily(options)
    const matching = family === 0 ? known : known.filter((entry) => entry.family === family)
    process.nextTick(() => {
      const [first] = matching
      if (first === undefined) {
        const error: LookupError = new Error(`getaddrinfo ENOTFOUND ${hostname}`)
        error.code = 'ENOTFOUND'
        callback(error, '', 0)
        return
      }
      if (options.all === true) {
        callback(null, matching)
        return
      }
      callback(null, first.address, first.family)
    })
  }
}

/** Where to open a transport socket to a name resolved once already. */
export interface ResolvedSocketTarget {
  readonly host: string
  readonly port: number
  readonly lookup: LookupFunction
}

/** Opens a transport socket; tests replace it. */
export type ConnectSocket = (target: ResolvedSocketTarget) => Duplex

/** A net.Socket connecting to the target, through its replayed lookup. */
export const connectResolvedSocket: ConnectSocket = (target) =>
  new Socket().connect({ host: target.host, port: target.port, lookup: target.lookup })
