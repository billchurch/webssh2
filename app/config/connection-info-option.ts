/**
 * Pure parsers for `options.connectionInfo` (#679): the opt-in status-bar
 * view of the negotiated SSH key exchange, host key and cipher.
 *
 * The setting is opt-in, so a malformed value never stops the server
 * (ADR 0002): it resolves to `false` (off) plus a warning naming the
 * setting. The raw value is never echoed into the warning.
 *
 * @pure
 */

export const CONNECTION_INFO_SETTING = 'options.connectionInfo'
export const CONNECTION_INFO_ENV = 'WEBSSH2_OPTIONS_CONNECTION_INFO'

export interface ConnectionInfoParseResult {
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
 * Parse the WEBSSH2_OPTIONS_CONNECTION_INFO value: `true`/`1` or
 * `false`/`0` (any case); anything else is off, with a warning.
 * @pure
 */
export function parseConnectionInfoEnv(raw: string): ConnectionInfoParseResult {
  const parsed = ENV_BOOLEANS.get(raw.trim().toLowerCase())
  if (parsed === undefined) {
    return {
      value: false,
      warning: `${CONNECTION_INFO_SETTING}: expected true, false, 1 or 0; using false`,
    }
  }
  return { value: parsed, warning: undefined }
}

/**
 * Validate a config.json value already known to be present.
 * @pure
 */
export function parseConnectionInfoFile(raw: unknown): ConnectionInfoParseResult {
  if (typeof raw === 'boolean') {
    return { value: raw, warning: undefined }
  }
  const actual = raw === null ? 'null' : typeof raw
  return {
    value: false,
    warning: `${CONNECTION_INFO_SETTING}: expected boolean, got ${actual}; using false`,
  }
}
