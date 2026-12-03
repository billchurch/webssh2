// app/auth/basic-auth-target.ts
// Where HTTP Basic Auth credentials may be kept for the socket's auto-connect.
// A browser resends cached Basic Auth credentials on any navigation to the
// server, including one a third-party link starts, so a GET /ssh/host/:host
// keeps them only for a target the operator allows:
//   - ssh.basicAuthAllowedHosts set: the target matches an entry (a list
//     whose entries were all invalid allows nothing);
//   - else ssh.host set: the target is ssh.host/ssh.port;
//   - else ssh.allowedSubnets set: any target (the subnet check runs at connect);
//   - else: no target.

import type { Config } from '../types/config.js'
import type { Result } from '../types/result.js'
import { parseHost, parsePort } from '../validation/ssh-target.js'
import { isConfiguredSshTarget, isSameSshTarget } from '../middleware/auth-processor.js'

/** The config key, used in warnings */
export const BASIC_AUTH_ALLOWED_HOSTS_SETTING = 'ssh.basicAuthAllowedHosts'

/** One parsed ssh.basicAuthAllowedHosts entry */
export interface AllowedHost {
  readonly host: string
  readonly port: number
}

// CIDR ranges and wildcards look like host patterns but would never match
const PATTERN_CHARS = /[/*]/

const fail = (reason: string): Result<never, string> => ({ ok: false, error: reason })

const splitBracketed = (entry: string): { host: string; port: string | undefined } | undefined => {
  // `[v6]` or `[v6]:port`
  const close = entry.indexOf(']')
  if (!entry.startsWith('[') || close === -1) {
    return undefined
  }
  const rest = entry.slice(close + 1)
  if (rest !== '' && !rest.startsWith(':')) {
    return undefined
  }
  return { host: entry.slice(1, close), port: rest === '' ? undefined : rest.slice(1) }
}

const splitEntry = (entry: string): { host: string; port: string | undefined } => {
  const bracketed = splitBracketed(entry)
  if (bracketed !== undefined) {
    return bracketed
  }
  const index = entry.indexOf(':')
  // No colon is a bare host; more than one is a bare IPv6 address, whose
  // port needs the [v6]:port form
  if (index === -1 || entry.includes(':', index + 1)) {
    return { host: entry, port: undefined }
  }
  return { host: entry.slice(0, index), port: entry.slice(index + 1) }
}

/**
 * Parse one entry: `host`, `host:port`, `[ipv6]`, `[ipv6]:port` or a bare
 * IPv6 address. A bare host means `defaultPort`. Host and port follow the
 * target parser's rules (ADR 0013).
 * @pure
 */
export function parseAllowedHostEntry(raw: unknown, defaultPort: number): Result<AllowedHost, string> {
  if (typeof raw !== 'string') {
    return fail('entry is not a string')
  }
  const entry = raw.trim()
  if (entry === '') {
    return fail('entry is empty')
  }
  if (PATTERN_CHARS.test(entry)) {
    return fail('wildcards and CIDR ranges are not supported; list each host')
  }

  const parts = splitEntry(entry)
  if (/[[\]]/.test(parts.host)) {
    return fail('malformed [ipv6] entry')
  }
  const host = parseHost(parts.host)
  if (!host.ok) {
    return fail(host.error.detail)
  }
  if (parts.port === '') {
    return fail('port is empty')
  }
  const port = parsePort(parts.port, defaultPort)
  if (!port.ok) {
    return fail(port.error.detail)
  }
  return { ok: true, value: { host: host.value, port: port.value } }
}

export interface AllowedHostsParseResult {
  /**
   * The valid entries, trimmed. Undefined when the operator listed nothing
   * (absent, null, `[]` or blank): the fallback rules apply. An empty array
   * when entries were given but none is valid: no target is allowed.
   */
  readonly hosts: string[] | undefined
  /** One line per dropped entry or malformed value, never echoing secrets */
  readonly warnings: string[]
}

const NO_TARGET_ALLOWED = 'no target is allowed for Basic Auth until it is fixed'

const describeEntry = (raw: unknown): string =>
  typeof raw === 'string' ? JSON.stringify(raw.trim().slice(0, 64)) : typeof raw

const isBlank = (entry: unknown): boolean => typeof entry === 'string' && entry.trim() === ''

/**
 * Normalise ssh.basicAuthAllowedHosts from config.json or the environment:
 * an array, or a comma-separated string. Invalid entries are dropped with a
 * warning and never stop the server (ADR 0002). A list that names entries
 * but keeps none fails closed: it allows no target, rather than falling back
 * to the rules for an unset list.
 * @pure
 */
export function parseBasicAuthAllowedHosts(raw: unknown): AllowedHostsParseResult {
  if (raw === undefined || raw === null) {
    return { hosts: undefined, warnings: [] }
  }
  if (typeof raw !== 'string' && !Array.isArray(raw)) {
    return {
      hosts: [],
      warnings: [
        `${BASIC_AUTH_ALLOWED_HOSTS_SETTING}: expected an array of strings, got ${typeof raw}; ${NO_TARGET_ALLOWED}`
      ]
    }
  }

  const listed: readonly unknown[] = typeof raw === 'string' ? raw.split(',') : raw
  const entries = listed.filter((entry) => !isBlank(entry))
  if (entries.length === 0) {
    return { hosts: undefined, warnings: [] }
  }

  const hosts: string[] = []
  const warnings: string[] = []
  for (const entry of entries) {
    // The default port does not affect validity; the match uses ssh.port
    const parsed = parseAllowedHostEntry(entry, 1)
    if (parsed.ok) {
      hosts.push((entry as string).trim())
    } else {
      warnings.push(`${BASIC_AUTH_ALLOWED_HOSTS_SETTING}: dropped entry ${describeEntry(entry)}: ${parsed.error}`)
    }
  }
  if (hosts.length === 0) {
    warnings.push(`${BASIC_AUTH_ALLOWED_HOSTS_SETTING}: no valid entries; ${NO_TARGET_ALLOWED}`)
  }
  return { hosts, warnings }
}

/** `[v6]` as a target host means the address inside the brackets */
const unbracket = (host: string): string =>
  host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host

/**
 * Check if Basic Auth credentials may be kept for an auto-connect to this
 * target. See the rules at the top of this file.
 * @pure
 */
export function isBasicAuthTargetAllowed(config: Config, host: string, port: number): boolean {
  // Undefined is unset; an array, even an empty one, is the operator's list
  // (config load turns an empty or blank list into undefined)
  const allowed = config.ssh.basicAuthAllowedHosts
  if (allowed !== undefined) {
    const targetHost = unbracket(host)
    return allowed.some((entry) => {
      const parsed = parseAllowedHostEntry(entry, config.ssh.port)
      return parsed.ok && isSameSshTarget(parsed.value, targetHost, port)
    })
  }

  const configuredHost = config.ssh.host
  if (configuredHost !== null && configuredHost !== '') {
    return isConfiguredSshTarget(config, host, port)
  }

  return (config.ssh.allowedSubnets ?? []).length > 0
}
