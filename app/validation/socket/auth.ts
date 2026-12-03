import type { Result } from '../../types/result.js'
import { VALIDATION_LIMITS } from '../../constants/index.js'
import type { AuthenticateMessage, AuthenticateRequest } from './types.js'
import { ensureRecord, collectOptionalDimensions } from './helpers.js'
import { safeGet } from '../../utils/safe-property-access.js'
import {
  HOST_FIELD,
  PORT_FIELD,
  TERM_FIELD,
  FORWARD_ALL_PROMPTS_FIELD,
  RESPONSES_FIELD,
  AUTH_DIMENSION_FIELDS
} from './fields.js'
import {
  parseCredentials,
  parseSshTarget,
  type ParseSshTargetOptions,
  type SshTargetDefaults
} from '../ssh-target.js'

/**
 * Parse an `authenticate` credential payload: the socket's entry point for a
 * login. The payload keeps the v1 socket contract's AuthCredentials format; it
 * is parsed here into Credentials and an SshTarget, with a missing port taking
 * config.ssh.port. Failures are a ValidationError (field `host`, `port` or
 * `credentials`) or, for the terminal size, a plain Error.
 */
export const validateAuthMessage = (
  data: unknown,
  cfg: SshTargetDefaults,
  options: ParseSshTargetOptions = {}
): Result<AuthenticateRequest> => {
  const recordResult = ensureRecord(data, 'Authentication data must be an object')
  if (!recordResult.ok) {
    return recordResult
  }
  const creds = recordResult.value

  const credentials = parseCredentials(creds)
  if (!credentials.ok) {
    return credentials
  }

  const target = parseSshTarget(
    {
      host: safeGet(creds, HOST_FIELD.key),
      port: safeGet(creds, PORT_FIELD.key),
      term: safeGet(creds, TERM_FIELD.key)
    },
    cfg,
    options
  )
  if (!target.ok) {
    return target
  }

  const dimensions = collectOptionalDimensions(
    creds,
    AUTH_DIMENSION_FIELDS,
    {
      min: VALIDATION_LIMITS.MIN_TERMINAL_ROWS,
      max: VALIDATION_LIMITS.MAX_TERMINAL_DIMENSION
    }
  )
  if (!dimensions.ok) {
    return dimensions
  }

  return {
    ok: true,
    value: {
      login: { target: target.value, credentials: credentials.value },
      ...dimensions.value,
      ...(safeGet(creds, FORWARD_ALL_PROMPTS_FIELD.key) === true
        ? { forwardAllKeyboardInteractivePrompts: true }
        : {})
    }
  }
}

const RESPONSES_ERROR_MESSAGE =
  `Responses must be an array of at most ${VALIDATION_LIMITS.MAX_KEYBOARD_INTERACTIVE_RESPONSES} ` +
  `strings of at most ${VALIDATION_LIMITS.MAX_PASSWORD_LENGTH} characters`

const isBoundedResponse = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= VALIDATION_LIMITS.MAX_PASSWORD_LENGTH

const validateKeyboardInteractiveResponses = (value: unknown): Result<string[]> => {
  if (
    !Array.isArray(value) ||
    value.length > VALIDATION_LIMITS.MAX_KEYBOARD_INTERACTIVE_RESPONSES ||
    !value.every(isBoundedResponse)
  ) {
    return { ok: false, error: new Error(RESPONSES_ERROR_MESSAGE) }
  }

  return { ok: true, value: [...value] }
}

/**
 * Validate the payload of the `authenticate` socket event, which carries
 * either a credential object or keyboard-interactive `{ responses }`.
 */
export const validateAuthenticateMessage = (
  data: unknown,
  cfg: SshTargetDefaults,
  options: ParseSshTargetOptions = {}
): Result<AuthenticateMessage> => {
  const recordResult = ensureRecord(data, 'Authentication data must be an object')
  if (!recordResult.ok) {
    return recordResult
  }

  const responses = safeGet(recordResult.value, RESPONSES_FIELD.key)
  if (responses !== undefined) {
    const responsesResult = validateKeyboardInteractiveResponses(responses)
    return responsesResult.ok
      ? { ok: true, value: { kind: 'keyboard-interactive', responses: responsesResult.value } }
      : responsesResult
  }

  const requestResult = validateAuthMessage(recordResult.value, cfg, options)
  return requestResult.ok
    ? { ok: true, value: { kind: 'credentials', request: requestResult.value } }
    : requestResult
}
