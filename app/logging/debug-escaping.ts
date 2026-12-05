// app/logging/debug-escaping.ts
// Keep DEBUG=webssh2:* output to one line per call, whatever its arguments hold

import { inspect, type InspectOptions } from 'node:util'
import type { Debug, Debugger } from 'debug'

const ESCAPE = 0x1b
const UNICODE_ESCAPE = String.raw`\u`
const INSTALLED = Symbol.for('webssh2.debugEscaping')

const isControlCodePoint = (codePoint: number): boolean =>
  codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ||
  codePoint === 0x2028 || codePoint === 0x2029

/**
 * Write control characters (C0 with CR and LF, DEL, C1, U+2028, U+2029) as
 * \uXXXX. `keepEscape` leaves ESC alone, for the colour codes that `%O`
 * adds on a terminal.
 * @pure
 */
export function escapeDebugText(text: string, keepEscape: boolean): string {
  let escaped = ''
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0
    const keep = !isControlCodePoint(codePoint) || (keepEscape && codePoint === ESCAPE)
    escaped += keep ? character : UNICODE_ESCAPE + codePoint.toString(16).padStart(4, '0')
  }
  return escaped
}

/**
 * Escape every string a debug call formats, before `debug` adds its own
 * prefix and colours. A username with a newline then cannot start a line of
 * its own (and pass for a JSON log record) in the shared stderr stream.
 * Installed once per process; every `debug` instance shares the hook. It
 * patches the shared `debug` module on purpose: modules import `debug`
 * directly, and this is the one place all their output passes through.
 */
export function installDebugEscaping(debugModule: Debug): void {
  if (Reflect.get(debugModule, INSTALLED) === true) {
    return
  }
  const formatArgs = debugModule.formatArgs
  debugModule.formatArgs = function escapedFormatArgs(this: Debugger, args: unknown[]): void {
    const useColors = Reflect.get(this, 'useColors') === true
    const inspectOptions = Reflect.get(this, 'inspectOpts') as InspectOptions | undefined
    for (const [index, arg] of args.entries()) {
      // debug's API formats in place. Only the format string (index 0)
      // carries the colour codes of %O output. An Error or object prints
      // its own text (a message, a stack) on several lines, so it is
      // rendered and escaped here too.
      if (typeof arg === 'string') {
        args.splice(index, 1, escapeDebugText(arg, index === 0 && useColors))
      } else if (index > 0 && typeof arg === 'object' && arg !== null) {
        args.splice(index, 1, escapeDebugText(inspect(arg, { ...inspectOptions, colors: false }), false))
      }
    }
    formatArgs.call(this, args)
  }
  Reflect.set(debugModule, INSTALLED, true)
}
