// tests/unit/config/algorithm-preset-config.vitest.ts
// ssh.algorithms.preset in config.json, its precedence against the
// per-category lists and the environment, and the unknown-name warning
// (issue #674). One rule for both sources: within a source, a per-category
// list overrides that source's preset; between sources, env beats config.json.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEnhancedConfig } from '../../../app/config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ALGORITHM_PRESETS } from '../../../app/config/algorithm-presets.js'
import { DEFAULT_SSH_ALGORITHMS } from '../../../app/config/default-config.js'
import { ALGORITHM_ENV_VARS } from '../../../app/constants/algorithm-env-vars.js'
import type { Config } from '../../../app/types/config.js'
import * as logger from '../../../app/logger.js'
import * as configLoader from '../../../app/config/config-loader.js'
import { TEST_SESSION_SECRET } from '../../test-constants.js'

vi.mock('../../../app/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof logger>()
  return { ...actual, logAlgorithmPresetConfigWarning: vi.fn() }
})

vi.mock('../../../app/config/config-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof configLoader>()
  return { ...actual, readConfigFile: vi.fn() }
})

const CNSA1 = ALGORITHM_PRESETS['cnsa1']
const STRICT = ALGORITHM_PRESETS['strict']

const fileResolution: configLoader.ConfigFileResolution = {
  location: 'currentWorkingDirectory',
  exists: true,
}
const noFileResolution: configLoader.ConfigFileResolution = {
  location: 'currentWorkingDirectory',
  exists: false,
}

async function load(
  fileAlgorithms: Record<string, unknown> | undefined,
  env: Record<string, string> = {}
): Promise<Config['ssh']['algorithms']> {
  if (fileAlgorithms !== undefined) {
    vi.mocked(configLoader.readConfigFile).mockResolvedValue({
      ok: true,
      value: JSON.stringify({ ssh: { algorithms: fileAlgorithms } }),
    })
  }
  const resolution = fileAlgorithms === undefined ? noFileResolution : fileResolution
  const result = await loadEnhancedConfig(resolution, TEST_SESSION_SECRET, env)
  if (!result.ok) {
    throw new Error(JSON.stringify(result.error))
  }
  return result.value.ssh.algorithms
}

describe('ssh.algorithms.preset in config.json', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('leaves the defaults unchanged when no preset is set', async () => {
    expect(await load(undefined)).toEqual(DEFAULT_SSH_ALGORITHMS)
    expect(await load({})).toEqual(DEFAULT_SSH_ALGORITHMS)
  })

  it.each(['cnsa1', 'strongest-first', 'modern', 'strict', 'legacy'])(
    'applies the %s preset',
    async (name) => {
      // eslint-disable-next-line security/detect-object-injection -- known preset names only
      expect(await load({ preset: name })).toEqual(ALGORITHM_PRESETS[name])
      expect(logger.logAlgorithmPresetConfigWarning).not.toHaveBeenCalled()
    }
  )

  it('lets a per-category list beside the preset override that category', async () => {
    const algorithms = await load({ preset: 'cnsa1', kex: ['ecdh-sha2-nistp521'] })
    expect(algorithms).toEqual({ ...CNSA1, kex: ['ecdh-sha2-nistp521'] })
  })

  it.each([['banana'], [42], [null]])(
    'warns and falls back to the defaults for the unknown preset %j',
    async (preset) => {
      expect(await load({ preset })).toEqual(DEFAULT_SSH_ALGORITHMS)
      expect(logger.logAlgorithmPresetConfigWarning).toHaveBeenCalledTimes(1)
      expect(logger.logAlgorithmPresetConfigWarning).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'config.json' })
      )
    }
  )

  it('treats an empty preset as unset, without a warning', async () => {
    expect(await load({ preset: '' })).toEqual(DEFAULT_SSH_ALGORITHMS)
    expect(logger.logAlgorithmPresetConfigWarning).not.toHaveBeenCalled()
  })

  it('keeps the per-category lists when the preset is unknown', async () => {
    const algorithms = await load({ preset: 'banana', kex: ['ecdh-sha2-nistp384'] })
    expect(algorithms).toEqual({ ...DEFAULT_SSH_ALGORITHMS, kex: ['ecdh-sha2-nistp384'] })
  })
})

describe('precedence between config.json and the environment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('an env per-category list overrides the config.json preset for that category', async () => {
    const algorithms = await load(
      { preset: 'cnsa1' },
      { [ALGORITHM_ENV_VARS.KEX]: 'ecdh-sha2-nistp521' }
    )
    expect(algorithms).toEqual({ ...CNSA1, kex: ['ecdh-sha2-nistp521'] })
  })

  it('an env preset replaces the config.json preset and its lists', async () => {
    const algorithms = await load(
      { preset: 'modern', kex: ['ecdh-sha2-nistp521'] },
      { [ALGORITHM_ENV_VARS.PRESET]: 'cnsa1' }
    )
    expect(algorithms).toEqual(CNSA1)
  })

  it('an env per-category list overrides the env preset', async () => {
    const algorithms = await load(undefined, {
      [ALGORITHM_ENV_VARS.PRESET]: 'strict',
      [ALGORITHM_ENV_VARS.HMAC]: 'hmac-sha2-512',
    })
    expect(algorithms).toEqual({ ...STRICT, hmac: ['hmac-sha2-512'] })
  })

  it('an unknown env preset warns and leaves the config.json preset in place', async () => {
    const algorithms = await load({ preset: 'cnsa1' }, { [ALGORITHM_ENV_VARS.PRESET]: 'banana' })
    expect(algorithms).toEqual(CNSA1)
    expect(logger.logAlgorithmPresetConfigWarning).toHaveBeenCalledTimes(1)
    expect(logger.logAlgorithmPresetConfigWarning).toHaveBeenCalledWith(
      expect.objectContaining({ source: ALGORITHM_ENV_VARS.PRESET })
    )
  })
})

describe('mapEnvironmentVariables preset warning hook', () => {
  it('fires for an unknown preset and maps nothing', () => {
    const onAlgorithmPresetWarning = vi.fn()
    const config = mapEnvironmentVariables(
      { [ALGORITHM_ENV_VARS.PRESET]: 'banana' },
      { onAlgorithmPresetWarning }
    )
    expect(config['ssh']).toBeUndefined()
    expect(onAlgorithmPresetWarning).toHaveBeenCalledTimes(1)
  })

  it('stays quiet for an empty or known preset', () => {
    const onAlgorithmPresetWarning = vi.fn()
    mapEnvironmentVariables({ [ALGORITHM_ENV_VARS.PRESET]: '' }, { onAlgorithmPresetWarning })
    mapEnvironmentVariables(
      { [ALGORITHM_ENV_VARS.PRESET]: 'strongest-first' },
      { onAlgorithmPresetWarning }
    )
    expect(onAlgorithmPresetWarning).not.toHaveBeenCalled()
  })
})
