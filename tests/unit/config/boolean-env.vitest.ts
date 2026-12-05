// tests/unit/config/boolean-env.vitest.ts
// Boolean environment variables: true/false, 1/0, yes/no and on/off in any
// case; anything else is ignored with a warning, never read as false.

import { describe, expect, it, vi } from 'vitest'
import { parseBooleanEnv, parseBooleanValue } from '../../../app/config/env-parser.js'
import {
  ENV_VAR_MAPPING,
  mapEnvironmentVariables,
  type BooleanEnvWarning
} from '../../../app/config/env-mapper.js'
import { loadEnhancedConfig } from '../../../app/config.js'
import { TEST_SESSION_SECRET } from '../../test-constants.js'

const TLS_ENABLED = 'WEBSSH2_LOGGING_SYSLOG_TLS_ENABLED'
const BOOLEAN_KEYS = Object.entries(ENV_VAR_MAPPING)
  .filter(([, mapping]) => mapping.type === 'boolean')
  .map(([name, mapping]) => [name, mapping.path] as const)

const readPath = (config: Record<string, unknown>, path: string): unknown =>
  path.split('.').reduce<unknown>(
    (node, key) => (typeof node === 'object' && node !== null ? Reflect.get(node, key) : undefined),
    config
  )

describe('parseBooleanValue', () => {
  it.each(['true', 'TRUE', 'True', '1', 'yes', 'YES', 'on', 'On', ' true '])('reads %j as true', (raw) => {
    expect(parseBooleanValue(raw)).toBe(true)
  })

  it.each(['false', 'FALSE', '0', 'no', 'No', 'off', 'OFF'])('reads %j as false', (raw) => {
    expect(parseBooleanValue(raw)).toBe(false)
  })

  it.each(['enabled', 'y', '2', 'tru', 'truee', 'null', ''])('does not read %j', (raw) => {
    expect(parseBooleanValue(raw)).toBeUndefined()
  })

  it('keeps the default for an unrecognised value', () => {
    expect(parseBooleanEnv('enabled', true)).toBe(true)
    expect(parseBooleanEnv('Yes', false)).toBe(true)
  })
})

describe('boolean environment variables', () => {
  it('has boolean variables to check', () => {
    expect(BOOLEAN_KEYS.length).toBeGreaterThan(15)
  })

  it.each(BOOLEAN_KEYS)('%s reads Yes and OFF', (name, path) => {
    expect(readPath(mapEnvironmentVariables({ [name]: 'Yes' }), path)).toBe(true)
    expect(readPath(mapEnvironmentVariables({ [name]: 'OFF' }), path)).toBe(false)
  })

  it.each(BOOLEAN_KEYS)('%s ignores an unrecognised value with a warning', (name, path) => {
    const warnings: BooleanEnvWarning[] = []
    const config = mapEnvironmentVariables({ [name]: 'enabled' }, {
      onBooleanWarning: (warning) => { warnings.push(warning) }
    })
    expect(readPath(config, path)).toBeUndefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.source).toBe(name)
    expect(warnings[0]?.reason).not.toContain('enabled;')
  })

  it('keeps syslog TLS on for an unrecognised value instead of falling back to plaintext', async () => {
    const result = await loadEnhancedConfig(
      { location: 'currentWorkingDirectory', exists: false },
      TEST_SESSION_SECRET,
      { WEBSSH2_LOGGING_SYSLOG_ENABLED: 'true', [TLS_ENABLED]: 'True' }
    )
    expect(result.ok && result.value.logging?.syslog?.tls?.enabled).toBe(true)

    const onWarning = vi.fn()
    const config = mapEnvironmentVariables({ [TLS_ENABLED]: 'Enabled' }, { onBooleanWarning: onWarning })
    expect(readPath(config, 'logging.syslog.tls.enabled')).toBeUndefined()
    expect(onWarning).toHaveBeenCalledTimes(1)
  })
})
