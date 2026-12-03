// app/validation/ssh-target.ts
// Parse SSH targets and credentials once, where input enters the server.
// SshTarget and Credentials can only be made here, so every layer past the
// entry points takes them as already valid and does not check them again
// (docs/adr/0013-parse-ssh-input-once-at-entry-points.md).

import type { Result } from '../types/result.js'
import type { Config } from '../types/config.js'
import { VALIDATION_LIMITS } from '../constants/validation.js'

declare const sshTargetBrand: unique symbol
declare const credentialsBrand: unique symbol

/** Where to connect: made only by {@link parseSshTarget} */
export interface SshTarget {
  readonly host: string
  readonly port: number
  /** Terminal type; config.ssh.term when the input had none or an invalid one */
  readonly term: string
  readonly [sshTargetBrand]: true
}

/** Who to log in as: made only by {@link parseCredentials} */
export interface Credentials {
  readonly username: string
  readonly password?: string
  readonly privateKey?: string
  readonly passphrase?: string
  readonly [credentialsBrand]: true
}

/** A parsed target with the credentials to use on it */
export interface SshLogin {
  readonly target: SshTarget
  readonly credentials: Credentials
}

export type ValidationField = 'host' | 'port' | 'credentials'

/** The generic reply to input that fails for a credential reason */
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid credentials'

const messageFor = (field: ValidationField): string => {
  switch (field) {
    case 'host':
      return 'Invalid host'
    case 'port':
      return 'Invalid port'
    case 'credentials':
      return INVALID_CREDENTIALS_MESSAGE
    default: {
      const unhandled: never = field
      return unhandled
    }
  }
}

/**
 * Invalid SSH input. The message names the field for a target ("Invalid host",
 * "Invalid port") and stays generic for credentials ("Invalid credentials").
 * `detail` says why, for server logs only: it never echoes the input.
 */
export class ValidationError extends Error {
  readonly field: ValidationField
  readonly detail: string

  constructor(field: ValidationField, detail: string) {
    super(messageFor(field))
    this.name = 'ValidationError'
    this.field = field
    this.detail = detail
  }
}

export interface RawSshTarget {
  readonly host?: unknown
  readonly port?: unknown
  readonly term?: unknown
}

/** The parts of the config the target parser falls back to */
export interface SshTargetDefaults {
  readonly ssh: Pick<Config['ssh'], 'port' | 'term'>
}

export interface ParseSshTargetOptions {
  /** Called when an invalid term is replaced by config.ssh.term, so the caller can log it */
  readonly onInvalidTerm?: () => void
}

const MIN_PORT = 1
const MAX_PORT = 65_535
const PORT_DIGITS = /^\d{1,5}$/
const TERM_PATTERN = /^[A-Za-z0-9._+-]{1,64}$/
// Whitespace, a control character or an invisible format character (such as
// a bidi override or zero-width space) anywhere in a host
const HOST_FORBIDDEN = /[\s\p{Cc}\p{Cf}]/u

const ok = <T>(value: T): Result<T, ValidationError> => ({ ok: true, value })
const fail = (field: ValidationField, detail: string): Result<never, ValidationError> => ({
  ok: false,
  error: new ValidationError(field, detail)
})

const isUnset = (value: unknown): boolean =>
  value === undefined || value === null || value === ''

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Read an own property only, so `__proto__` or inherited keys never count as input
 */
const readOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? Reflect.get(record, key) : undefined

const toPortNumber = (raw: unknown): number | undefined => {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? raw : undefined
  }
  if (typeof raw === 'string' && PORT_DIGITS.test(raw)) {
    return Number(raw)
  }
  return undefined
}

/**
 * Port: an integer 1-65535 written as decimal digits, as a string or a number.
 * Empty or missing means config.ssh.port. Nothing is truncated or clamped.
 */
export const parsePort = (raw: unknown, defaultPort: number): Result<number, ValidationError> => {
  if (isUnset(raw)) {
    return ok(defaultPort)
  }

  const port = toPortNumber(raw)
  if (port === undefined || port < MIN_PORT || port > MAX_PORT) {
    return fail('port', 'port must be an integer from 1 to 65535')
  }
  return ok(port)
}

/**
 * Host: trimmed, non-empty, at most MAX_HOSTNAME_LENGTH, with no whitespace,
 * control or invisible format characters. No hostname grammar: allowedSubnets and DNS resolution
 * stay the access control.
 */
export const parseHost = (raw: unknown): Result<string, ValidationError> => {
  if (typeof raw !== 'string') {
    return fail('host', 'host must be a string')
  }
  // Check the raw length: trimming first would let padding bypass the limit
  if (raw.length > VALIDATION_LIMITS.MAX_HOSTNAME_LENGTH) {
    return fail('host', 'host is too long')
  }

  const host = raw.trim()
  if (host === '') {
    return fail('host', 'host is empty')
  }
  if (HOST_FORBIDDEN.test(host)) {
    return fail('host', 'host contains whitespace, a control or a format character')
  }
  return ok(host)
}

/**
 * Term: matches TERM_PATTERN. Missing or empty means config.ssh.term; an
 * invalid one also falls back to config.ssh.term (reported through
 * onInvalidTerm) and is never a reason to refuse the connection.
 */
export const parseTerm = (
  raw: unknown,
  defaultTerm: string,
  onInvalidTerm?: () => void
): string => {
  if (isUnset(raw)) {
    return defaultTerm
  }
  if (typeof raw === 'string' && TERM_PATTERN.test(raw)) {
    return raw
  }
  onInvalidTerm?.()
  return defaultTerm
}

/**
 * Parse where to connect. Each entry point picks the raw host, port and term
 * from its own input (and supplies config.ssh.host when it allows a default
 * host) before calling this.
 */
export const parseSshTarget = (
  raw: RawSshTarget,
  cfg: SshTargetDefaults,
  options: ParseSshTargetOptions = {}
): Result<SshTarget, ValidationError> => {
  const host = parseHost(raw.host)
  if (!host.ok) {
    return host
  }

  const port = parsePort(raw.port, cfg.ssh.port)
  if (!port.ok) {
    return port
  }

  const term = parseTerm(raw.term, cfg.ssh.term, options.onInvalidTerm)
  return ok({ host: host.value, port: port.value, term } as SshTarget)
}

const parseUsername = (raw: unknown): Result<string, ValidationError> => {
  if (typeof raw !== 'string') {
    return fail('credentials', 'username must be a string')
  }
  if (raw.length > VALIDATION_LIMITS.MAX_USERNAME_LENGTH) {
    return fail('credentials', 'username is too long')
  }
  const username = raw.trim()
  if (username === '') {
    return fail('credentials', 'username is empty')
  }
  return ok(username)
}

/**
 * An optional secret: missing, null or empty means absent. Secrets are kept
 * exactly as given (never trimmed).
 */
const parseSecret = (
  raw: unknown,
  field: string,
  maxLength: number
): Result<string | undefined, ValidationError> => {
  if (isUnset(raw)) {
    return ok(undefined)
  }
  if (typeof raw !== 'string') {
    return fail('credentials', `${field} must be a string`)
  }
  if (raw.length > maxLength) {
    return fail('credentials', `${field} is too long`)
  }
  return ok(raw)
}

interface Secrets {
  readonly password: string | undefined
  readonly privateKey: string | undefined
  readonly passphrase: string | undefined
}

const parseSecrets = (record: Record<string, unknown>): Result<Secrets, ValidationError> => {
  const password = parseSecret(
    readOwn(record, 'password'), 'password', VALIDATION_LIMITS.MAX_PASSWORD_LENGTH
  )
  if (!password.ok) {
    return password
  }
  const privateKey = parseSecret(
    readOwn(record, 'privateKey'), 'privateKey', VALIDATION_LIMITS.MAX_PRIVATE_KEY_LENGTH
  )
  if (!privateKey.ok) {
    return privateKey
  }
  const passphrase = parseSecret(
    readOwn(record, 'passphrase'), 'passphrase', VALIDATION_LIMITS.MAX_PASSPHRASE_LENGTH
  )
  if (!passphrase.ok) {
    return passphrase
  }
  return ok({ password: password.value, privateKey: privateKey.value, passphrase: passphrase.value })
}

/**
 * Parse who to log in as. Checks shape only: whether the credentials carry a
 * usable auth method is for auth/auth-method-policy.ts to decide.
 * The passphrase is kept only alongside a private key.
 */
export const parseCredentials = (raw: unknown): Result<Credentials, ValidationError> => {
  if (!isRecord(raw)) {
    return fail('credentials', 'credentials must be an object')
  }

  const username = parseUsername(readOwn(raw, 'username'))
  if (!username.ok) {
    return username
  }

  const secrets = parseSecrets(raw)
  if (!secrets.ok) {
    return secrets
  }

  const { password, privateKey, passphrase } = secrets.value
  return ok({
    username: username.value,
    ...(password === undefined ? {} : { password }),
    ...(privateKey === undefined ? {} : { privateKey }),
    ...(privateKey === undefined || passphrase === undefined ? {} : { passphrase })
  } as Credentials)
}
