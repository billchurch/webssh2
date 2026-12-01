import type { ClientAuthenticatePayload } from '../types/events.d'

interface TerminalSize {
  cols: number
  rows: number
}

/**
 * The payload for the `authenticate` event, before sanitizing: the stored
 * credentials, then the terminal size (a zero dimension is left out), then
 * the login form's fields. Each later source overrides the earlier ones.
 */
export const mergeAuthPayload = (
  base: Partial<ClientAuthenticatePayload>,
  dims: TerminalSize,
  formData: Partial<ClientAuthenticatePayload> | null
): Partial<ClientAuthenticatePayload> => ({
  ...base,
  ...(dims.cols > 0 ? { cols: dims.cols } : {}),
  ...(dims.rows > 0 ? { rows: dims.rows } : {}),
  ...(formData ?? {})
})
