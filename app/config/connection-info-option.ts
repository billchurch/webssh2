/**
 * Parsers for `options.connectionInfo` (#679): the opt-in status-bar view
 * of the negotiated SSH key exchange, host key and cipher. A malformed
 * value resolves to off with a warning (ADR 0002).
 *
 * @pure
 */

import {
  parseOptInBooleanEnv,
  parseOptInBooleanFile,
  type OptInBooleanParseResult
} from './terminal-option-parser.js'

export const CONNECTION_INFO_SETTING = 'options.connectionInfo'
export const CONNECTION_INFO_ENV = 'WEBSSH2_OPTIONS_CONNECTION_INFO'

/**
 * Parse the WEBSSH2_OPTIONS_CONNECTION_INFO value: `true`/`1` or
 * `false`/`0`; anything else is off, with a warning.
 * @pure
 */
export function parseConnectionInfoEnv(raw: string): OptInBooleanParseResult {
  return parseOptInBooleanEnv(CONNECTION_INFO_SETTING, raw)
}

/**
 * Validate a config.json value already known to be present.
 * @pure
 */
export function parseConnectionInfoFile(raw: unknown): OptInBooleanParseResult {
  return parseOptInBooleanFile(CONNECTION_INFO_SETTING, raw)
}
