// tests/unit/config/connection-info-option.vitest.ts
// options.connectionInfo (#679): opt-in, off by default, and a malformed
// value warns and falls back to off (ADR 0002).

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONNECTION_INFO_ENV,
  parseConnectionInfoEnv,
  parseConnectionInfoFile
} from '../../../app/config/connection-info-option.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import { validateConfigSchema } from '../../../app/utils/schema-validator.js'
import { loadEnhancedConfig } from '../../../app/config.js'
import * as logger from '../../../app/logger.js'
import * as configLoader from '../../../app/config/config-loader.js'
import { TEST_SECRET_123, TEST_SESSION_SECRET } from '../../test-constants.js'

vi.mock('../../../app/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof logger>()
  return { ...actual, logConnectionInfoConfigWarning: vi.fn() }
})

vi.mock('../../../app/config/config-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof configLoader>()
  return { ...actual, readConfigFile: vi.fn() }
})

describe('parseConnectionInfoEnv', () => {
  it.each([
    ['true', true],
    ['1', true],
    ['TRUE', true],
    ['false', false],
    ['0', false]
  ])('reads %j as %j', (raw, value) => {
    expect(parseConnectionInfoEnv(raw)).toEqual({ value, warning: undefined })
  })

  it.each(['yes', 'enabled-ish', '22'])('falls back to false with a warning for %j', (raw) => {
    const parsed = parseConnectionInfoEnv(raw)
    expect(parsed.value).toBe(false)
    expect(parsed.warning).toContain('options.connectionInfo')
    expect(parsed.warning).not.toContain(raw)
  })
})

describe('parseConnectionInfoFile', () => {
  it.each([true, false])('keeps the boolean %j', (raw) => {
    expect(parseConnectionInfoFile(raw)).toEqual({ value: raw, warning: undefined })
  })

  it.each([['yes', 'string'], [1, 'number'], [null, 'null']])(
    'falls back to false for %j',
    (raw, kind) => {
      expect(parseConnectionInfoFile(raw)).toEqual({
        value: false,
        warning: `options.connectionInfo: expected boolean, got ${kind}; using false`
      })
    }
  )
})

describe('options.connectionInfo in the config', () => {
  it('defaults to false and validates when enabled', () => {
    const cfg = createDefaultConfig(TEST_SECRET_123)
    expect(cfg.options.connectionInfo).toBe(false)
    const result = validateConfigSchema({
      ...cfg,
      options: { ...cfg.options, connectionInfo: true }
    })
    expect(result.ok).toBe(true)
  })

  it('maps WEBSSH2_OPTIONS_CONNECTION_INFO', () => {
    const out = mapEnvironmentVariables({ [CONNECTION_INFO_ENV]: 'true' })
    expect((out['options'] as { connectionInfo?: boolean }).connectionInfo).toBe(true)
    expect(mapEnvironmentVariables({})['options']).toBeUndefined()
  })
})

describe('startup with an invalid options.connectionInfo', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('warns and starts with it off from config.json', async () => {
    vi.mocked(configLoader.readConfigFile).mockResolvedValue({
      ok: true,
      value: JSON.stringify({ options: { connectionInfo: 'yes' } })
    })
    const result = await loadEnhancedConfig(
      { location: 'currentWorkingDirectory', exists: true },
      TEST_SESSION_SECRET,
      {}
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.options.connectionInfo).toBe(false)
    }
    expect(logger.logConnectionInfoConfigWarning).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'config.json' })
    )
  })

  it('warns and starts with it off from the environment', async () => {
    const result = await loadEnhancedConfig(
      { location: 'currentWorkingDirectory', exists: false },
      TEST_SESSION_SECRET,
      { [CONNECTION_INFO_ENV]: 'yes' }
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.options.connectionInfo).toBe(false)
    }
    expect(logger.logConnectionInfoConfigWarning).toHaveBeenCalledWith(
      expect.objectContaining({ source: CONNECTION_INFO_ENV })
    )
  })

  it('enables it from the environment without a warning', async () => {
    const result = await loadEnhancedConfig(
      { location: 'currentWorkingDirectory', exists: false },
      TEST_SESSION_SECRET,
      { [CONNECTION_INFO_ENV]: 'true' }
    )
    expect(result.ok && result.value.options.connectionInfo).toBe(true)
    expect(logger.logConnectionInfoConfigWarning).not.toHaveBeenCalled()
  })
})
