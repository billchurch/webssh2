import { BOOLEAN_WORDS_TEXT, parseBooleanValue } from './env-parser.js'

/**
 * Pure parsers for opt-in boolean settings, such as
 * `options.terminal.shiftEnterNewline` (#497, #649) and
 * `options.connectionInfo` (#679).
 *
 * The settings are opt-in, so a malformed value must never stop the server
 * (ADR 0002): it resolves to `false` (off) plus a warning naming the
 * setting. The raw value is never echoed into the warning.
 *
 * @pure
 */

export const SHIFT_ENTER_NEWLINE_SETTING = 'options.terminal.shiftEnterNewline'

export interface OptInBooleanParseResult {
  readonly value: boolean
  readonly warning: string | undefined
}

/**
 * Parse an opt-in boolean environment value: true/1/yes/on or
 * false/0/no/off, in any case. Anything else keeps the default (off), with
 * a warning naming `setting`.
 * @pure
 */
export function parseOptInBooleanEnv(setting: string, raw: string): OptInBooleanParseResult {
  const parsed = parseBooleanValue(raw)
  if (parsed === undefined) {
    return {
      value: false,
      warning: `${setting}: expected ${BOOLEAN_WORDS_TEXT}; using false`,
    }
  }
  return { value: parsed, warning: undefined }
}

/**
 * Validate an opt-in boolean config.json value already known to be present.
 * @pure
 */
export function parseOptInBooleanFile(setting: string, raw: unknown): OptInBooleanParseResult {
  if (typeof raw === 'boolean') {
    return { value: raw, warning: undefined }
  }
  const actual = raw === null ? 'null' : typeof raw
  return {
    value: false,
    warning: `${setting}: expected boolean, got ${actual}; using false`,
  }
}

/**
 * Parse the WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE value.
 * @pure
 */
export function parseShiftEnterNewlineEnv(raw: string): OptInBooleanParseResult {
  return parseOptInBooleanEnv(SHIFT_ENTER_NEWLINE_SETTING, raw)
}

/**
 * Validate a config.json shiftEnterNewline value already known to be present.
 * @pure
 */
export function parseShiftEnterNewlineFile(raw: unknown): OptInBooleanParseResult {
  return parseOptInBooleanFile(SHIFT_ENTER_NEWLINE_SETTING, raw)
}
