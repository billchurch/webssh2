// app/utils/client-address.ts
// Client address of a Socket.IO connection for logs and log rate limits,
// resolved with the same `trust proxy` rules Express applies to req.ip.

import { isIP } from 'node:net'
import express, { type Request } from 'express'
import { isTrustProxyEnabled } from '../config/trust-proxy.js'
import type { TrustProxySetting } from '../types/config.js'

export interface ClientAddressInput {
  /** Address of the TCP peer (the proxy, when there is one) */
  readonly peerAddress: string
  /** Raw X-Forwarded-For header value(s) */
  readonly forwardedFor?: string | readonly string[]
}

export interface ResolvedClientAddress {
  readonly address: string
  /** Whether the peer is a trusted proxy, so its X-Forwarded-* headers count */
  readonly peerTrusted: boolean
}

export type ClientAddressResolver = (input: ClientAddressInput) => ResolvedClientAddress

type TrustFn = (address: string, hop: number) => boolean

const UNTRUSTED: ClientAddressResolver = (input) => ({
  address: input.peerAddress,
  peerTrusted: false
})

const resolverCache = new WeakMap<object, ClientAddressResolver>()

/**
 * Resolver for an `http.trustProxy` setting. With no proxy trusted the peer
 * address is used and X-Forwarded-For is ignored. Otherwise Express itself
 * (its compiled `trust proxy` function and req.ip) picks the address, and
 * anything that is not an IP address falls back to the peer address, so a
 * malformed header can neither choose the logged address nor remove it.
 */
export function createClientAddressResolver(
  setting: TrustProxySetting | undefined
): ClientAddressResolver {
  if (!isTrustProxyEnabled(setting)) {
    return UNTRUSTED
  }

  // Never serves requests: only evaluates Express's trust proxy rules
  const probe = express()
  probe.disable('x-powered-by')
  probe.set('trust proxy', setting)
  const compiled: unknown = probe.get('trust proxy fn')
  if (typeof compiled !== 'function') {
    return UNTRUSTED
  }
  const trust = compiled as TrustFn
  const requestPrototype: Request = probe.request

  return (input) => {
    if (!trust(input.peerAddress, 0)) {
      return { address: input.peerAddress, peerTrusted: false }
    }
    const headerValue = joinHeader(input.forwardedFor)
    const view = Object.create(requestPrototype, {
      headers: { value: headerValue === undefined ? {} : { 'x-forwarded-for': headerValue } },
      socket: { value: { remoteAddress: input.peerAddress } }
    }) as Request
    const resolved = view.ip
    const address = resolved !== undefined && isIP(resolved) !== 0 ? resolved : input.peerAddress
    return { address, peerTrusted: true }
  }
}

/** One resolver per HTTP config object, so a socket does not build its own. */
export function getClientAddressResolver(http: {
  readonly trustProxy?: TrustProxySetting
}): ClientAddressResolver {
  const cached = resolverCache.get(http)
  if (cached !== undefined) {
    return cached
  }
  const created = createClientAddressResolver(http.trustProxy)
  resolverCache.set(http, created)
  return created
}

function joinHeader(value: string | readonly string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined
  }
  return typeof value === 'string' ? value : value.join(',')
}
