// tests/unit/config/socket-budget-config.vitest.ts
// Config for the per-socket limits: defaults, environment variables, schema

import { describe, expect, it } from 'vitest'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { mapEnvironmentVariables } from '../../../app/config/env-mapper.js'
import { ConfigSchema } from '../../../app/schemas/config-schema.js'

describe('per-socket limit config', () => {
  it('ships defaults that leave normal use alone', () => {
    const config = createCompleteDefaultConfig()
    expect(config.ssh.maxQueuedInputBytes).toBe(4 * 1024 * 1024)
    expect(config.ssh.maxConcurrentExecs).toBe(4)
    expect(config.ssh.socketHighWaterMark).toBe(16 * 1024)
  })

  it('maps the environment variables', () => {
    const result = mapEnvironmentVariables({
      WEBSSH2_SSH_MAX_QUEUED_INPUT_BYTES: '1048576',
      WEBSSH2_SSH_MAX_CONCURRENT_EXECS: '2'
    })
    expect(result).toMatchObject({ ssh: { maxQueuedInputBytes: 1_048_576, maxConcurrentExecs: 2 } })
  })

  it('rejects values that are not positive integers', () => {
    const config = createCompleteDefaultConfig()
    const bad = { ...config, ssh: { ...config.ssh, maxConcurrentExecs: 0, maxQueuedInputBytes: -1 } }
    expect(ConfigSchema.safeParse(bad).success).toBe(false)
    expect(ConfigSchema.safeParse(config).success).toBe(true)
  })
})

describe('SFTP operation limit config', () => {
  it('defaults to 8 and maps its environment variable', () => {
    expect(createCompleteDefaultConfig().ssh.sftp?.maxConcurrentOperations).toBe(8)
    expect(
      mapEnvironmentVariables({ WEBSSH2_SSH_SFTP_MAX_CONCURRENT_OPERATIONS: '3' })
    ).toMatchObject({ ssh: { sftp: { maxConcurrentOperations: 3 } } })
  })
})
