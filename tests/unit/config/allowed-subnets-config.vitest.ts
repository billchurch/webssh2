// tests/unit/config/allowed-subnets-config.vitest.ts
// allowedSubnets entries are validated when the config loads (ADR 0002)

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEnhancedConfig } from '../../../app/config.js'
import * as logger from '../../../app/logger.js'
import * as configLoader from '../../../app/config/config-loader.js'
import { isIpInSubnets } from '../../../app/ssh/hostname-resolver.js'
import {
  TEST_IPS,
  TEST_MALFORMED_SUBNETS,
  TEST_SESSION_SECRET,
  TEST_SUBNETS
} from '../../test-constants.js'

vi.mock('../../../app/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof logger>()
  return { ...actual, logAllowedSubnetsConfigWarning: vi.fn() }
})

vi.mock('../../../app/config/config-loader.js', async (importOriginal) => {
  const actual = await importOriginal<typeof configLoader>()
  return { ...actual, readConfigFile: vi.fn() }
})

const NO_FILE = { location: 'currentWorkingDirectory', exists: false } as const
const WITH_FILE = { location: 'currentWorkingDirectory', exists: true } as const

describe('allowedSubnets validation at config load', () => {
  beforeEach(() => {
    vi.mocked(logger.logAllowedSubnetsConfigWarning).mockClear()
  })

  it('drops a malformed WEBSSH2_SSH_ALLOWED_SUBNETS entry with a warning', async () => {
    const result = await loadEnhancedConfig(NO_FILE, TEST_SESSION_SECRET, {
      WEBSSH2_SSH_ALLOWED_SUBNETS: `${TEST_SUBNETS.PRIVATE_10},${TEST_MALFORMED_SUBNETS.THREE_OCTETS}`
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.ssh.allowedSubnets).toEqual([TEST_SUBNETS.PRIVATE_10])
    }
    expect(logger.logAllowedSubnetsConfigWarning).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logger.logAllowedSubnetsConfigWarning).mock.calls[0]?.[0].reason)
      .toContain(TEST_MALFORMED_SUBNETS.THREE_OCTETS)
  })

  it('refuses every target when no entry is valid, and still loads', async () => {
    const result = await loadEnhancedConfig(NO_FILE, TEST_SESSION_SECRET, {
      WEBSSH2_SSH_ALLOWED_SUBNETS: TEST_MALFORMED_SUBNETS.THREE_OCTETS
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      const subnets = result.value.ssh.allowedSubnets ?? []
      expect(subnets.length).toBeGreaterThan(0)
      expect(isIpInSubnets(TEST_IPS.ANY, subnets)).toBe(false)
    }
    expect(logger.logAllowedSubnetsConfigWarning).toHaveBeenCalledTimes(2)
  })

  it('validates telnet.allowedSubnets from config.json', async () => {
    vi.mocked(configLoader.readConfigFile).mockResolvedValue({
      ok: true,
      value: JSON.stringify({
        telnet: { allowedSubnets: [TEST_MALFORMED_SUBNETS.PREFIX_TRAILING, TEST_SUBNETS.PRIVATE_192] }
      })
    })
    const result = await loadEnhancedConfig(WITH_FILE, TEST_SESSION_SECRET, {})
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.telnet?.allowedSubnets).toEqual([TEST_SUBNETS.PRIVATE_192])
    }
    expect(vi.mocked(logger.logAllowedSubnetsConfigWarning).mock.calls[0]?.[0].reason)
      .toContain('telnet.allowedSubnets')
  })

  it('logs nothing for valid entries', async () => {
    const result = await loadEnhancedConfig(NO_FILE, TEST_SESSION_SECRET, {
      WEBSSH2_SSH_ALLOWED_SUBNETS: `${TEST_SUBNETS.PRIVATE_10},${TEST_SUBNETS.ANY_V6}`
    })
    expect(result.ok && result.value.ssh.allowedSubnets).toEqual([
      TEST_SUBNETS.PRIVATE_10,
      TEST_SUBNETS.ANY_V6
    ])
    expect(logger.logAllowedSubnetsConfigWarning).not.toHaveBeenCalled()
  })
})
