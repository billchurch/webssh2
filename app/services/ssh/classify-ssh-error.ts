import type { ConnectionErrorPayload } from '../../types/contracts/v1/socket.js'

/**
 * Category of an SSH connection error, as shown in the client's error modal.
 */
export type SshErrorType = ConnectionErrorPayload['errorType']

export interface SshErrorClassification {
  readonly type: SshErrorType
  /** Non-empty error text, taken from the error's message or code */
  readonly message: string
  /** Short title for the error modal */
  readonly title: string
  /** Host named by a DNS lookup failure, when the error carries one */
  readonly host?: string
}

interface ErrorFields {
  readonly message: string
  readonly code: string | undefined
  readonly level: string | undefined
  readonly hostname: string | undefined
  /** The DNS failure code from `code` or the message, if the error is one */
  readonly dnsCode: string | undefined
}

function titleFor(type: SshErrorType): string {
  switch (type) {
    case 'auth':
      return 'Authentication Failed'
    case 'algorithm':
      return 'Algorithm Mismatch'
    case 'timeout':
      return 'Connection Timeout'
    case 'network':
      return 'Connection Failed'
    case 'dns':
      return 'Host Not Found'
    case 'unknown':
      return 'SSH Connection Error'
    default: {
      const unreachable: never = type
      return unreachable
    }
  }
}

/**
 * Substring rules over the lower-cased message, checked in order. They decide
 * only errors whose structured fields (`level`, `code`) don't.
 */
const MESSAGE_RULES: ReadonlyArray<{ type: SshErrorType; needles: readonly string[] }> = [
  { type: 'auth', needles: ['authentication', 'auth', 'password', 'permission denied'] },
  { type: 'algorithm', needles: ['algorithm', 'handshake', 'no matching'] },
  { type: 'timeout', needles: ['timeout', 'timed out'] },
  { type: 'network', needles: ['econnrefused', 'enotfound', 'connect', 'network', 'unreachable'] },
]

const DNS_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
  'EAI_FAIL',
  'EAI_NODATA',
  // c-ares (dns.Resolver)
  'ENODATA',
  'ESERVFAIL',
  'EREFUSED',
  'ETIMEOUT',
  'EBADRESP'
])
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'EPIPE',
])
const TIMEOUT_CODES = new Set(['ETIMEDOUT'])
const TIMEOUT_LEVELS = new Set(['client-timeout'])
const AUTH_LEVELS = new Set(['client-authentication'])

const DNS_MESSAGE_PATTERN = /getaddrinfo (E[A-Z_]+)/
const DNS_CODE_WORD = /^E[A-Z_]+$/
const UNSAFE_HOST_CHARS = /[^\w.:[\]-]/g
const MAX_HOSTNAME_LENGTH = 253

function readString(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null || !(key in value)) {
    return undefined
  }
  try {
    const field: unknown = Reflect.get(value, key)
    return typeof field === 'string' && field !== '' ? field : undefined
  } catch {
    // A throwing getter carries no usable text
    return undefined
  }
}

const UNKNOWN_ERROR_TEXT = 'Unknown SSH error'

/** "AggregateError [ECONNREFUSED]: ..." gives ECONNREFUSED; "TypeError: ..." gives TypeError */
function textFromStack(stack: string | undefined): string | undefined {
  if (stack === undefined) {
    return undefined
  }
  const code = /^\w+\s\[(\w+)\]/.exec(stack)?.[1]
  if (code !== undefined) {
    return code
  }
  const name = /^(\w+)/.exec(stack)?.[1]
  return name === 'Error' ? undefined : name
}

/**
 * Non-empty text for an Error. ssh2 can emit errors with an empty message
 * but a useful code (ECONNREFUSED), so fall back to the code, the stack's
 * leading type and code, then the error's name.
 */
function textFromError(error: Error): string {
  if (error.message !== '') {
    return error.message
  }
  const fallback = readString(error, 'code') ?? textFromStack(error.stack)
  if (fallback !== undefined) {
    return fallback
  }
  return error.name !== '' && error.name !== 'Error' ? error.name : 'Connection failed'
}

function extractMessage(error: unknown): string {
  if (error instanceof Error) {
    return textFromError(error)
  }
  if (typeof error === 'string' && error !== '') {
    return error
  }
  return readString(error, 'message') ?? readString(error, 'code') ?? UNKNOWN_ERROR_TEXT
}

function findDnsCode(code: string | undefined, message: string): string | undefined {
  if (code !== undefined && DNS_CODES.has(code)) {
    return code
  }
  const fromMessage = DNS_MESSAGE_PATTERN.exec(message)?.[1]
  return fromMessage !== undefined && DNS_CODES.has(fromMessage) ? fromMessage : undefined
}

function extractFields(error: unknown): ErrorFields {
  const message = extractMessage(error)
  const code = readString(error, 'code')
  return {
    message,
    code,
    level: readString(error, 'level'),
    hostname: readString(error, 'hostname'),
    dnsCode: findDnsCode(code, message),
  }
}

function classifyByMessage(message: string): SshErrorType | undefined {
  const lower = message.toLowerCase()
  return MESSAGE_RULES.find((rule) => rule.needles.some((needle) => lower.includes(needle)))?.type
}

/**
 * Rules over ssh2's structured fields: `level`, then the DNS, timeout and
 * network codes. The DNS code also comes from a `getaddrinfo E…` message,
 * Node's own rendering of the code. `undefined` when the fields don't decide.
 */
function classifyByFields(fields: ErrorFields): SshErrorType | undefined {
  const { code, level } = fields
  if (level !== undefined && AUTH_LEVELS.has(level)) {
    return 'auth'
  }
  if (level !== undefined && TIMEOUT_LEVELS.has(level)) {
    return 'timeout'
  }
  if (fields.dnsCode !== undefined) {
    return 'dns'
  }
  if (code !== undefined && TIMEOUT_CODES.has(code)) {
    return 'timeout'
  }
  if (code !== undefined && NETWORK_CODES.has(code)) {
    return 'network'
  }
  return undefined
}

function sanitizeHost(raw: string): string | undefined {
  const host = raw.replaceAll(UNSAFE_HOST_CHARS, '').slice(0, MAX_HOSTNAME_LENGTH)
  return host === '' ? undefined : host
}

/**
 * The host in a Node DNS error message: the word after `getaddrinfo`,
 * skipping the error code when one follows (`getaddrinfo ENOTFOUND host`).
 */
function hostFromDnsMessage(message: string): string | undefined {
  const words = message.split(/\s+/)
  const start = words.indexOf('getaddrinfo')
  if (start === -1) {
    return undefined
  }
  const next = words.at(start + 1)
  const host = next !== undefined && DNS_CODE_WORD.test(next) ? words.at(start + 2) : next
  return host === undefined || host === '' ? undefined : host
}

function extractDnsHost(fields: ErrorFields): string | undefined {
  if (fields.dnsCode === undefined) {
    return undefined
  }
  const raw = fields.hostname ?? hostFromDnsMessage(fields.message)
  return raw === undefined ? undefined : sanitizeHost(raw)
}

/**
 * Classify an SSH connection error for the client's error modal.
 *
 * Pure and total: accepts anything ssh2 or Node's socket layer may emit
 * (Error, plain objects with `message`/`code`/`level`, strings) and never throws.
 *
 * The structured fields decide first, since they name the failure more
 * reliably than words in the message (`connect ETIMEDOUT` is a timeout, and
 * ssh2's handshake `client-timeout` is not an algorithm mismatch). The
 * message rules decide only what the fields leave open.
 */
export function classifySshError(error: unknown): SshErrorClassification {
  const fields = extractFields(error)
  const type = classifyByFields(fields) ?? classifyByMessage(fields.message) ?? 'unknown'
  const host = extractDnsHost(fields)
  const base = { type, message: fields.message, title: titleFor(type) }
  return host === undefined ? base : { ...base, host }
}
