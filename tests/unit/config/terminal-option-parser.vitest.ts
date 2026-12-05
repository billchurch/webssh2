import { describe, expect, it, vi } from 'vitest'
import {
  parseShiftEnterNewlineEnv,
  parseShiftEnterNewlineFile,
  SHIFT_ENTER_NEWLINE_SETTING
} from '../../../app/config/terminal-option-parser.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'

const getShiftEnter = (config: Record<string, unknown>): unknown => {
  const options = config['options'] as Record<string, unknown> | undefined
  const terminal = options?.['terminal'] as Record<string, unknown> | undefined
  return terminal?.['shiftEnterNewline']
}

describe('parseShiftEnterNewlineEnv', () => {
  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
  ])('maps %j to %j without a warning', (raw, expected) => {
    expect(parseShiftEnterNewlineEnv(raw)).toEqual({ value: expected, warning: undefined })
  })

  it.each([['maybe'], ['enable'], [''], ['null']])('falls back to false for %j', (raw) => {
    const result = parseShiftEnterNewlineEnv(raw)
    expect(result.value).toBe(false)
    expect(result.warning).toContain(SHIFT_ENTER_NEWLINE_SETTING)
  })

  it('does not echo the raw value in the warning', () => {
    expect(parseShiftEnterNewlineEnv('surprise-value').warning).not.toContain('surprise-value')
  })
})

describe('parseShiftEnterNewlineFile', () => {
  it.each([[true], [false]])('keeps %j without a warning', (raw) => {
    expect(parseShiftEnterNewlineFile(raw)).toEqual({ value: raw, warning: undefined })
  })

  it.each([
    ['yes', 'string'],
    [1, 'number'],
    [null, 'null'],
    [{}, 'object'],
  ])('falls back to false for %j and names its type', (raw, type) => {
    const result = parseShiftEnterNewlineFile(raw)
    expect(result.value).toBe(false)
    expect(result.warning).toContain(SHIFT_ENTER_NEWLINE_SETTING)
    expect(result.warning).toContain(`got ${type}`)
  })
})

describe('WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE mapping', () => {
  it('maps a valid value without firing the hook', () => {
    const onTerminalWarning = vi.fn()
    const config = mapEnvironmentVariables(
      { WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE: 'true' },
      { onTerminalWarning }
    )
    expect(getShiftEnter(config)).toBe(true)
    expect(onTerminalWarning).not.toHaveBeenCalled()
  })

  it('maps an invalid value to false and fires the hook once', () => {
    const onTerminalWarning = vi.fn()
    const config = mapEnvironmentVariables(
      { WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE: '' },
      { onTerminalWarning }
    )
    expect(getShiftEnter(config)).toBe(false)
    expect(onTerminalWarning).toHaveBeenCalledOnce()
  })

  it('leaves the setting unset when the env var is absent', () => {
    expect(getShiftEnter(mapEnvironmentVariables({}))).toBeUndefined()
  })
})
