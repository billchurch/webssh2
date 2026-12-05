// tests/integration/startup-shift-enter-resilience.vitest.ts
// A non-boolean options.terminal.shiftEnterNewline must warn and fall back to
// false rather than stop startup (opt-in rule, ADR 0002; issue #649).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEnhancedConfig } from '../../app/config.js'
import type { Config, ConfigValidationError } from '../../app/types/config.js'
import type { Result } from '../../app/types/result.js'
import * as logger from '../../app/logger.js'
import * as configLoader from '../../app/config/config-loader.js'
import { SHIFT_ENTER_NEWLINE_SETTING as SETTING } from '../../app/config/terminal-option-parser.js'
import { TEST_SESSION_SECRET } from '../test-constants.js'

vi.mock('../../app/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof logger>()
  return {
    ...actual,
    logTerminalConfigWarning: vi.fn()
  }
})

vi.mock('../../app/config/config-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof configLoader>()
  return {
    ...actual,
    readConfigFile: vi.fn()
  }
})

const ENV_VAR = 'WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE'

const noFileResolution: configLoader.ConfigFileResolution = {
  location: 'currentWorkingDirectory',
  exists: false,
}

const fileResolution: configLoader.ConfigFileResolution = {
  location: 'currentWorkingDirectory',
  exists: true,
}

function withConfigFile(content: unknown): void {
  vi.mocked(configLoader.readConfigFile).mockResolvedValue({ ok: true, value: JSON.stringify(content) })
}

type LoadResult = Result<Config, ConfigValidationError[]>

async function loadWithFile(shiftEnterNewline: unknown): Promise<LoadResult> {
  withConfigFile({ options: { terminal: { shiftEnterNewline } } })
  return loadEnhancedConfig(fileResolution, TEST_SESSION_SECRET, {})
}

async function loadWithEnv(value: string): Promise<LoadResult> {
  return loadEnhancedConfig(noFileResolution, TEST_SESSION_SECRET, { [ENV_VAR]: value })
}

describe('startup with an invalid shiftEnterNewline (issue #649)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('from config.json', () => {
    it.each([['yes'], [1], [null], [{}], [['true']]])(
      'warns once and falls back to false for %j',
      async (value) => {
        const result = await loadWithFile(value)

        expect(result.ok).toBe(true)
        if (result.ok) {
          expect(result.value.options.terminal?.shiftEnterNewline).toBe(false)
        }
        expect(logger.logTerminalConfigWarning).toHaveBeenCalledTimes(1)
        expect(logger.logTerminalConfigWarning).toHaveBeenCalledWith(
          expect.objectContaining({ source: 'config.json', setting: SETTING })
        )
      }
    )

    it.each([[true], [false]])('keeps a valid boolean %j without warning', async (value) => {
      const result = await loadWithFile(value)

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.value.options.terminal?.shiftEnterNewline).toBe(value)
      }
      expect(logger.logTerminalConfigWarning).not.toHaveBeenCalled()
    })

    it('does not warn when the setting is absent', async () => {
      withConfigFile({ options: {} })
      const result = await loadEnhancedConfig(fileResolution, TEST_SESSION_SECRET, {})

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.value.options.terminal?.shiftEnterNewline).toBe(false)
      }
      expect(logger.logTerminalConfigWarning).not.toHaveBeenCalled()
    })

    it('still rejects an invalid value in another schema field', async () => {
      withConfigFile({ options: { autoLog: 'yes', terminal: { shiftEnterNewline: 'yes' } } })
      const result = await loadEnhancedConfig(fileResolution, TEST_SESSION_SECRET, {})

      expect(result.ok).toBe(false)
    })
  })

  describe(`from ${ENV_VAR}`, () => {
    it.each([['maybe'], ['enable'], ['2'], [''], ['null']])(
      'warns once and falls back to false for %j',
      async (value) => {
        const result = await loadWithEnv(value)

        expect(result.ok).toBe(true)
        if (result.ok) {
          expect(result.value.options.terminal?.shiftEnterNewline).toBe(false)
        }
        expect(logger.logTerminalConfigWarning).toHaveBeenCalledTimes(1)
        expect(logger.logTerminalConfigWarning).toHaveBeenCalledWith(
          expect.objectContaining({ source: ENV_VAR, setting: SETTING })
        )
      }
    )

    it.each([
      ['true', true],
      ['1', true],
      ['TRUE', true],
      ['yes', true],
      ['on', true],
      ['false', false],
      ['0', false],
      ['Off', false],
    ])('maps %j to %j without warning', async (value, expected) => {
      const result = await loadWithEnv(value)

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.value.options.terminal?.shiftEnterNewline).toBe(expected)
      }
      expect(logger.logTerminalConfigWarning).not.toHaveBeenCalled()
    })

    it('lets an invalid env value override a valid config.json value with false', async () => {
      withConfigFile({ options: { terminal: { shiftEnterNewline: true } } })
      const result = await loadEnhancedConfig(fileResolution, TEST_SESSION_SECRET, {
        [ENV_VAR]: 'maybe',
      })

      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.value.options.terminal?.shiftEnterNewline).toBe(false)
      }
      expect(logger.logTerminalConfigWarning).toHaveBeenCalledTimes(1)
    })
  })
})
