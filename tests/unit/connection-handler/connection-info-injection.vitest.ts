// tests/unit/connection-handler/connection-info-injection.vitest.ts
// buildTempConfig connectionInfo flag (#679): present only while enabled.

import { describe, it, expect } from 'vitest'
import { buildTempConfig } from '../../../app/connectionHandler.js'
import type { Config } from '../../../app/types/config.js'
import { makeReq, defaultConfig } from './injection-test-helpers.js'

function cfgWithConnectionInfo(enabled: boolean): Config {
  return { ...defaultConfig, options: { ...defaultConfig.options, connectionInfo: enabled } }
}

describe('buildTempConfig - connectionInfo', () => {
  it('injects connectionInfo: true when enabled', () => {
    const tempConfig = buildTempConfig(makeReq(), cfgWithConnectionInfo(true))
    expect(tempConfig['connectionInfo']).toBe(true)
  })

  it('leaves the field out entirely when disabled', () => {
    const tempConfig = buildTempConfig(makeReq(), cfgWithConnectionInfo(false))
    expect('connectionInfo' in tempConfig).toBe(false)
  })

  it('leaves the field out for telnet', () => {
    const tempConfig = buildTempConfig(makeReq(), cfgWithConnectionInfo(true), {
      protocol: 'telnet'
    })
    expect('connectionInfo' in tempConfig).toBe(false)
  })
})
