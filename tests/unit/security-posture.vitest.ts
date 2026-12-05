// tests/unit/security-posture.vitest.ts
// Unit tests for the startup security posture audit

import { describe, it, expect } from 'vitest'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import {
  auditSecurityPosture,
  EXAMPLE_SESSION_SECRETS,
  findWeakAlgorithms,
  type SecurityPostureWarning
} from '../../app/security-posture.js'
import type { Config } from '../../app/types/config.js'
import { ALGORITHM_PRESETS } from '../../app/config/algorithm-presets.js'
import { TEST_SESSION_SECRET, TEST_SUBNETS } from '../test-constants.js'

function findWarning(
  warnings: SecurityPostureWarning[],
  check: SecurityPostureWarning['check']
): SecurityPostureWarning | undefined {
  return warnings.find((warning) => warning.check === check)
}

function createHardenedConfig(): Config {
  const config = createDefaultConfig()
  config.ssh.hostKeyVerification.enabled = true
  config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
  if (config.telnet !== undefined) {
    config.telnet.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
  }
  config.csp.mode = 'enforce'
  config.http.origins = ['gw.example:443']
  const cnsa1 = ALGORITHM_PRESETS['cnsa1']
  if (cnsa1 !== undefined) {
    config.ssh.algorithms = { ...cnsa1 }
  }
  return config
}

describe('auditSecurityPosture', () => {
  it('flags host key verification, ssh subnets, non-enforced CSP and weak algorithms on the default config', () => {
    const warnings = auditSecurityPosture(createDefaultConfig())

    expect(warnings).toHaveLength(4)
    expect(findWarning(warnings, 'ssh_weak_algorithms_allowed')).toBeDefined()
    expect(findWarning(warnings, 'host_key_verification_disabled')).toBeDefined()
    expect(findWarning(warnings, 'ssh_allowed_subnets_empty')).toBeDefined()
    expect(findWarning(warnings, 'csp_not_enforced')).toBeDefined()
  })

  it('does not flag telnet subnets when telnet is disabled (default)', () => {
    const warnings = auditSecurityPosture(createDefaultConfig())

    expect(findWarning(warnings, 'telnet_allowed_subnets_empty')).toBeUndefined()
  })

  it('flags telnet subnets when telnet is enabled with empty subnets', () => {
    const config = createDefaultConfig()
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
    }

    const warnings = auditSecurityPosture(config)

    expect(findWarning(warnings, 'telnet_allowed_subnets_empty')).toBeDefined()
  })

  it('does not flag telnet subnets when telnet is enabled with subnets configured', () => {
    const config = createDefaultConfig()
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
      config.telnet.allowedSubnets = [TEST_SUBNETS.PRIVATE_192]
    }

    const warnings = auditSecurityPosture(config)

    expect(findWarning(warnings, 'telnet_allowed_subnets_empty')).toBeUndefined()
  })

  it('treats whitespace-only subnet entries as empty', () => {
    const config = createDefaultConfig()
    config.ssh.allowedSubnets = [' ']

    const warnings = auditSecurityPosture(config)

    expect(findWarning(warnings, 'ssh_allowed_subnets_empty')).toBeDefined()
  })

  it('treats blank-string subnet entries as empty', () => {
    const config = createDefaultConfig()
    config.ssh.allowedSubnets = ['']
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
      config.telnet.allowedSubnets = ['', ' ']
    }

    const warnings = auditSecurityPosture(config)

    expect(findWarning(warnings, 'ssh_allowed_subnets_empty')).toBeDefined()
    expect(findWarning(warnings, 'telnet_allowed_subnets_empty')).toBeDefined()
  })

  it('does not treat a real subnet alongside a blank entry as empty', () => {
    const config = createDefaultConfig()
    config.ssh.allowedSubnets = ['', TEST_SUBNETS.PRIVATE_10]

    const warnings = auditSecurityPosture(config)

    expect(findWarning(warnings, 'ssh_allowed_subnets_empty')).toBeUndefined()
  })

  it('returns zero warnings for a fully hardened config', () => {
    const warnings = auditSecurityPosture(createHardenedConfig())

    expect(warnings).toHaveLength(0)
  })

  it('returns zero warnings for a hardened config with telnet enabled', () => {
    const config = createHardenedConfig()
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
    }

    const warnings = auditSecurityPosture(config)

    expect(warnings).toHaveLength(0)
  })

  it.each([...EXAMPLE_SESSION_SECRETS])(
    'flags the published example session secret %s',
    (secret) => {
      const config = createHardenedConfig()
      config.session.secret = secret

      const warning = findWarning(auditSecurityPosture(config), 'session_secret_example_value')

      expect(warning?.configKey).toBe('session.secret')
      expect(warning?.message).toMatch(/^SECURITY WARNING: the session secret is a value published/)
    }
  )

  it('flags an example session secret regardless of case and surrounding whitespace', () => {
    const config = createHardenedConfig()
    config.session.secret = ' Change-This-Secret\n'

    expect(
      findWarning(auditSecurityPosture(config), 'session_secret_example_value')
    ).toBeDefined()
  })

  it('does not flag a session secret that is not a published example', () => {
    const config = createHardenedConfig()
    config.session.secret = TEST_SESSION_SECRET

    expect(
      findWarning(auditSecurityPosture(config), 'session_secret_example_value')
    ).toBeUndefined()
  })

  it('does not flag a generated default session secret', () => {
    const warnings = auditSecurityPosture(createDefaultConfig())

    expect(findWarning(warnings, 'session_secret_example_value')).toBeUndefined()
  })

  it('does not crash on a partial hand-built config', () => {
    const partial = { ssh: {} } as unknown as Config

    const warnings = auditSecurityPosture(partial)

    expect(findWarning(warnings, 'host_key_verification_disabled')).toBeDefined()
    expect(findWarning(warnings, 'ssh_allowed_subnets_empty')).toBeDefined()
    expect(findWarning(warnings, 'telnet_allowed_subnets_empty')).toBeUndefined()
  })

  it('treats undefined telnet allowedSubnets as empty when telnet is enabled', () => {
    const partial = { ssh: {}, telnet: { enabled: true } } as unknown as Config

    const warnings = auditSecurityPosture(partial)

    expect(findWarning(warnings, 'telnet_allowed_subnets_empty')).toBeDefined()
  })

  it('names the right config key in each warning', () => {
    const config = createDefaultConfig()
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
    }

    const warnings = auditSecurityPosture(config)

    const hostKey = findWarning(warnings, 'host_key_verification_disabled')
    expect(hostKey?.configKey).toBe('ssh.hostKeyVerification.enabled')
    expect(hostKey?.message).toContain('host key verification')
    expect(hostKey?.remediation).toContain('ssh.hostKeyVerification.enabled')

    const sshSubnets = findWarning(warnings, 'ssh_allowed_subnets_empty')
    expect(sshSubnets?.configKey).toBe('ssh.allowedSubnets')
    expect(sshSubnets?.message).toContain('ssh.allowedSubnets')
    expect(sshSubnets?.remediation).toContain('ssh.allowedSubnets')

    const telnetSubnets = findWarning(warnings, 'telnet_allowed_subnets_empty')
    expect(telnetSubnets?.configKey).toBe('telnet.allowedSubnets')
    expect(telnetSubnets?.message).toContain('telnet.allowedSubnets')
    expect(telnetSubnets?.remediation).toContain('telnet.allowedSubnets')
  })
})

describe('allowedSubnets entries that allow every address', () => {
  it('flags an ssh 0.0.0.0/0 entry, naming the family', () => {
    const config = createHardenedConfig()
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10, TEST_SUBNETS.ANY]
    const warning = findWarning(auditSecurityPosture(config), 'ssh_allowed_subnets_allow_all')
    expect(warning?.configKey).toBe('ssh.allowedSubnets')
    expect(warning?.message).toContain('IPv4')
    expect(warning?.message).not.toContain('IPv6')
  })

  it('flags a telnet ::/0 entry while telnet is enabled', () => {
    const config = createHardenedConfig()
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
      config.telnet.allowedSubnets = [TEST_SUBNETS.ANY_V6]
    }
    const warning = findWarning(auditSecurityPosture(config), 'telnet_allowed_subnets_allow_all')
    expect(warning?.configKey).toBe('telnet.allowedSubnets')
    expect(warning?.message).toContain('IPv6')
  })

  it('does not flag telnet /0 while telnet is disabled', () => {
    const config = createHardenedConfig()
    if (config.telnet !== undefined) {
      config.telnet.allowedSubnets = [TEST_SUBNETS.ANY]
    }
    expect(findWarning(auditSecurityPosture(config), 'telnet_allowed_subnets_allow_all')).toBeUndefined()
  })

  it('does not flag restricted lists', () => {
    expect(findWarning(auditSecurityPosture(createHardenedConfig()), 'ssh_allowed_subnets_allow_all'))
      .toBeUndefined()
  })
})

describe('csp posture warnings', () => {
  it('warns when csp.mode is not enforce (report-only default is non-enforcing)', () => {
    const config = createDefaultConfig()
    config.ssh.hostKeyVerification.enabled = true
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    // leave csp.mode at default 'report-only'

    const warnings = auditSecurityPosture(config)

    expect(warnings.some((w) => w.check === 'csp_not_enforced')).toBe(true)
  })

  it('warns when enforce is combined with wildcard http.origins', () => {
    const config = createDefaultConfig()
    config.ssh.hostKeyVerification.enabled = true
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    config.http.origins = ['*:*']
    config.csp.mode = 'enforce'

    const warnings = auditSecurityPosture(config)

    expect(warnings.some((w) => w.check === 'csp_connect_src_wildcard')).toBe(true)
  })

  it('no csp warnings when enforce + concrete origins', () => {
    const config = createDefaultConfig()
    config.ssh.hostKeyVerification.enabled = true
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    config.http.origins = ['gw.example:443']
    config.csp.mode = 'enforce'

    const warnings = auditSecurityPosture(config)

    expect(warnings.some((w) => w.check.startsWith('csp_'))).toBe(false)
  })

  it('does not warn csp_not_enforced when mode is enforce', () => {
    const config = createDefaultConfig()
    config.ssh.hostKeyVerification.enabled = true
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    config.http.origins = ['gw.example:443']
    config.csp.mode = 'enforce'

    const warnings = auditSecurityPosture(config)

    expect(warnings.some((w) => w.check === 'csp_not_enforced')).toBe(false)
  })

  it('warns csp_disabled (not csp_not_enforced) when mode is off', () => {
    const config = createDefaultConfig()
    config.ssh.hostKeyVerification.enabled = true
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    config.csp.mode = 'off'

    const warnings = auditSecurityPosture(config)

    expect(warnings.some((w) => w.check === 'csp_disabled')).toBe(true)
    expect(warnings.some((w) => w.check === 'csp_not_enforced')).toBe(false)
  })

  it('does not warn csp_connect_src_wildcard when mode is report-only (even with wildcard origins)', () => {
    const config = createDefaultConfig()
    config.ssh.hostKeyVerification.enabled = true
    config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
    config.http.origins = ['*:*']
    config.csp.mode = 'report-only'

    const warnings = auditSecurityPosture(config)

    expect(warnings.some((w) => w.check === 'csp_connect_src_wildcard')).toBe(false)
  })
})

describe('weak SSH algorithm posture', () => {
  it('names each SHA-1 and CBC algorithm the default lists allow', () => {
    const warning = findWarning(
      auditSecurityPosture(createDefaultConfig()),
      'ssh_weak_algorithms_allowed'
    )

    expect(warning?.configKey).toBe('ssh.algorithms')
    expect(warning?.algorithms).toEqual(
      expect.arrayContaining(['diffie-hellman-group14-sha1', 'ssh-rsa', 'aes256-cbc', 'hmac-sha1'])
    )
    for (const name of warning?.algorithms ?? []) {
      expect(warning?.message).toContain(name)
    }
  })

  it('finds SHA-1 kex, host keys and MACs and CBC ciphers, in that order', () => {
    expect(
      findWeakAlgorithms({
        kex: ['curve25519-sha256', 'diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1'],
        serverHostKey: ['ssh-ed25519', 'ssh-rsa', 'ssh-dss', 'rsa-sha2-512'],
        cipher: ['aes256-gcm@openssh.com', 'aes128-cbc', '3des-cbc'],
        hmac: ['hmac-sha2-256', 'hmac-sha1', 'hmac-sha1-etm@openssh.com']
      })
    ).toEqual([
      'diffie-hellman-group14-sha1',
      'diffie-hellman-group1-sha1',
      'ssh-rsa',
      'ssh-dss',
      'aes128-cbc',
      '3des-cbc',
      'hmac-sha1',
      'hmac-sha1-etm@openssh.com'
    ])
  })

  it('does not flag the cnsa1 preset', () => {
    const cnsa1 = ALGORITHM_PRESETS['cnsa1']
    expect(cnsa1).toBeDefined()
    expect(findWeakAlgorithms(cnsa1 ?? {})).toEqual([])
  })

  it('does not change the algorithm lists', () => {
    const config = createDefaultConfig()
    const before = structuredClone(config.ssh.algorithms)
    auditSecurityPosture(config)
    expect(config.ssh.algorithms).toEqual(before)
  })
})

describe('session cookie name prefix', () => {
  it('warns when a __Host- name cannot be set because no HTTPS proxy is listed', () => {
    const config = createDefaultConfig(TEST_SESSION_SECRET)
    config.session.name = '__Host-webssh2.sid'
    expect(findWarning(auditSecurityPosture(config), 'session_cookie_prefix_needs_https')).toBeDefined()

    config.http.trustProxy = ['loopback']
    expect(findWarning(auditSecurityPosture(config), 'session_cookie_prefix_needs_https')).toBeUndefined()
  })

  it('does not warn for the default name', () => {
    const config = createDefaultConfig(TEST_SESSION_SECRET)
    expect(findWarning(auditSecurityPosture(config), 'session_cookie_prefix_needs_https')).toBeUndefined()
  })
})
