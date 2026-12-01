/**
 * Format checks for the CSS colours the client accepts from config and URL
 * parameters: `#rgb` / `#rrggbb`, `rgb()` / `rgba()` with three or four
 * integer channels, or a bare colour keyword.
 *
 * The `rgb()` check splits on commas instead of using one regular
 * expression, so a long hostile value can't make it backtrack.
 */

const HEX_COLOR = /^#(?:[\da-fA-F]{3}){1,2}$/
const NAMED_COLOR = /^[a-zA-Z]+$/
const RGB_FUNCTION = /^rgba?\(([^()]*)\)$/
const RGB_CHANNEL = /^\d{1,3}$/

function isRgbColor(value: string): boolean {
  const inner = RGB_FUNCTION.exec(value)?.[1]
  if (inner === undefined) {
    return false
  }
  const channels = inner.split(',')
  if (channels.length < 3 || channels.length > 4) {
    return false
  }
  return channels.every((channel) => RGB_CHANNEL.test(channel.trim()))
}

export function isCssColor(value: string): boolean {
  return HEX_COLOR.test(value) || NAMED_COLOR.test(value) || isRgbColor(value)
}
