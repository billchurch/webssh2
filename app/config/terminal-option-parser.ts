/**
 * Pure parsers for `options.terminal.shiftEnterNewline` (#497, #649).
 *
 * The setting is opt-in, so a malformed value must never stop the server
 * (ADR 0002): it resolves to `false` (off) plus a warning naming the
 * setting. The raw value is never echoed into the warning.
 *
 * @pure
 */

export const SHIFT_ENTER_NEWLINE_SETTING = 'options.terminal.shiftEnterNewline'

export interface ShiftEnterNewlineParseResult {
  readonly value: boolean
  readonly warning: string | undefined
}

const ENV_BOOLEANS: ReadonlyMap<string, boolean> = new Map([
  ['true', true],
  ['1', true],
  ['false', false],
  ['0', false],
])

/**
 * Parse the WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE value. `true`/`1` and
 * `false`/`0` keep their existing meaning; anything else is off, with a warning.
 * @pure
 */
export function parseShiftEnterNewlineEnv(raw: string): ShiftEnterNewlineParseResult {
  const parsed = ENV_BOOLEANS.get(raw)
  if (parsed === undefined) {
    return {
      value: false,
      warning: `${SHIFT_ENTER_NEWLINE_SETTING}: expected true, false, 1 or 0; using false`,
    }
  }
  return { value: parsed, warning: undefined }
}

/**
 * Validate a config.json value already known to be present.
 * @pure
 */
export function parseShiftEnterNewlineFile(raw: unknown): ShiftEnterNewlineParseResult {
  if (typeof raw === 'boolean') {
    return { value: raw, warning: undefined }
  }
  const actual = raw === null ? 'null' : typeof raw
  return {
    value: false,
    warning: `${SHIFT_ENTER_NEWLINE_SETTING}: expected boolean, got ${actual}; using false`,
  }
}
