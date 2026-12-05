// tests/unit/auth/privatekey-authentication.vitest.ts
// Tests for private key authentication flow - Issue #441
// Tests the complete flow from config to SSH connection

import { describe, it, expect } from 'vitest'
import {
  basicAuthReceivedEvent,
  processAuthentication,
  extractConfigCredentials,
  hasConfigCredentials
} from '../../../app/middleware/auth-processor.js'
import { applyAuthEvent, readAuthState } from '../../../app/auth/auth-session-adapter.js'
import { hasUsableCredential } from '../../../app/auth/auth-method-policy.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import type { Config } from '../../../app/types/config.js'
import {
  TEST_USERNAME,
  TEST_PASSWORD,
  TEST_SSH_PRIVATE_KEY_VALID,
  TEST_PASSPHRASE,
  TEST_SSH,
  TEST_IPS,
  TEST_PORTS
} from '../../test-constants.js'

// Helper functions to reduce duplication
interface ConfigOptions {
  username?: string
  password?: string | null
  privateKey?: string | null
  passphrase?: string | null
  host?: string
  port?: number
}

function createTestConfig(options: ConfigOptions = {}): Config {
  const config = createDefaultConfig()
  config.user.name = options.username ?? TEST_USERNAME
  config.user.password = 'password' in options ? options.password : null
  config.user.privateKey = 'privateKey' in options ? options.privateKey : TEST_SSH_PRIVATE_KEY_VALID
  config.user.passphrase = 'passphrase' in options ? options.passphrase : null
  config.ssh.host = options.host ?? TEST_SSH.HOST
  config.ssh.port = options.port ?? TEST_SSH.PORT
  return config
}

/**
 * Read stored Basic Auth credentials back through the auth session adapter,
 * as the socket does: a login needs a target and a password or private key.
 * Flattened here for the assertions.
 */
function storedLogin(
  stored: Record<string, unknown>,
  config: Config = createTestConfig()
): Record<string, unknown> | null {
  const { login } = readAuthState({ usedBasicAuth: true, sshCredentials: stored }, config)
  const target = login?.target ?? null
  if (login === null || target === null || !hasUsableCredential(login.credentials)) {
    return null
  }
  return { ...login.credentials, host: target.host, port: target.port }
}

/** The session the auth middleware writes for an accepted login */
function createSessionData(
  authResult: Parameters<typeof basicAuthReceivedEvent>[0],
  config: Config
): Record<string, unknown> {
  const session: Record<string, unknown> = {}
  applyAuthEvent(session, basicAuthReceivedEvent(authResult, config), config)
  return session
}

function processAuthAndCreateSession(config: Config): {
  authResult: ReturnType<typeof processAuthentication> & { ok: true }
  sessionData: ReturnType<typeof createSessionData>
  sshCreds: Record<string, unknown>
} {
  const authResult = processAuthentication(config, null)
  expect(authResult.ok).toBe(true)
  if (!authResult.ok) {
    throw new Error('Auth failed')
  }
  const sessionData = createSessionData(authResult.value, config)
  return { authResult, sessionData, sshCreds: sessionData.sshCredentials as Record<string, unknown> }
}

describe('Private Key Authentication - Issue #441', () => {
  describe('Bug #1: Session data includes host and port', () => {
    it('should include host and port in session credentials from config', () => {
      const config = createTestConfig()
      const { sshCreds } = processAuthAndCreateSession(config)

      expect(sshCreds).toHaveProperty('username', TEST_USERNAME)
      expect(sshCreds).toHaveProperty('host', TEST_SSH.HOST)
      expect(sshCreds).toHaveProperty('port', TEST_SSH.PORT)
      expect(sshCreds).toHaveProperty('privateKey')
      expect(typeof sshCreds.privateKey).toBe('string')
    })

    it('should use config SSH host and port when creating session', () => {
      const config = createTestConfig({
        username: 'keyuser',
        host: TEST_IPS.PRIVATE_192_100,
        port: TEST_PORTS.sshServerUnit
      })
      const { sshCreds } = processAuthAndCreateSession(config)

      expect(sshCreds.host).toBe(TEST_IPS.PRIVATE_192_100)
      expect(sshCreds.port).toBe(TEST_PORTS.sshServerUnit)
    })
  })

  describe('Bug #2: stored session credentials parse successfully', () => {
    it('should convert session credentials with privateKey to AuthCredentials', () => {
      const config = createTestConfig()
      const { sshCreds } = processAuthAndCreateSession(config)

      // This is what BasicAuthProvider.getCredentials() does
      const credentials = storedLogin(sshCreds)

      expect(credentials).not.toBeNull()
      expect(credentials?.username).toBe(TEST_USERNAME)
      expect(credentials?.host).toBe(TEST_SSH.HOST)
      expect(credentials?.port).toBe(TEST_SSH.PORT)
      expect(credentials?.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)
    })

    it('should fail when host is missing from session credentials', () => {
      const sessionCreds = {
        username: TEST_USERNAME,
        privateKey: TEST_SSH_PRIVATE_KEY_VALID,
        port: TEST_SSH.PORT
        // Missing host - should fail
      }

      const credentials = storedLogin(sessionCreds)
      expect(credentials).toBeNull()
    })

    it('should default to config.ssh.port when port is missing from session credentials', () => {
      const sessionCreds = {
        username: TEST_USERNAME,
        privateKey: TEST_SSH_PRIVATE_KEY_VALID,
        host: TEST_SSH.HOST
        // Missing port - defaults to config.ssh.port
      }

      const credentials = storedLogin(sessionCreds, createTestConfig({ port: TEST_PORTS.sshServerUnit }))
      expect(credentials).not.toBeNull()
      expect(credentials?.port).toBe(TEST_PORTS.sshServerUnit)
    })
  })

  describe('Bug #3: Private key extraction from config', () => {
    it('should extract privateKey from config.user', () => {
      const config = createTestConfig()
      const extracted = extractConfigCredentials(config)

      expect(extracted).not.toBeNull()
      expect(extracted?.username).toBe(TEST_USERNAME)
      expect(extracted?.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)
    })

    it('should extract privateKey and passphrase from config', () => {
      const config = createTestConfig({ passphrase: TEST_PASSPHRASE })
      const extracted = extractConfigCredentials(config)

      expect(extracted).not.toBeNull()
      expect(extracted?.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)
      expect(extracted?.passphrase).toBe(TEST_PASSPHRASE)
    })

    it('should validate config has credentials with privateKey', () => {
      const config = createTestConfig()
      const hasCredentials = hasConfigCredentials(config)
      expect(hasCredentials).toBe(true)
    })

    it('should not validate config without privateKey or password', () => {
      const config = createTestConfig({ privateKey: null, password: null })
      const hasCredentials = hasConfigCredentials(config)
      expect(hasCredentials).toBe(false)
    })
  })

  describe('Complete authentication flow with privateKey', () => {
    it('should successfully authenticate with privateKey from config', () => {
      const config = createTestConfig()

      // Step 1: Process authentication
      const authResult = processAuthentication(config, null)
      expect(authResult.ok).toBe(true)
      if (!authResult.ok) {return}

      expect(authResult.value.source).toBe('config')
      expect(authResult.value.credentials.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)

      // Step 2: Create session data
      const sessionData = createSessionData(authResult.value, config)
      expect(sessionData.usedBasicAuth).toBe(true)

      // Step 3: Verify session has complete credentials
      const sshCreds = sessionData.sshCredentials as Record<string, unknown>
      expect(sshCreds.username).toBe(TEST_USERNAME)
      expect(sshCreds.host).toBe(TEST_SSH.HOST)
      expect(sshCreds.port).toBe(TEST_SSH.PORT)
      expect(sshCreds.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)

      // Step 4: Parse the stored credentials (simulates BasicAuthProvider)
      const credentials = storedLogin(sshCreds)
      expect(credentials).not.toBeNull()
      expect(credentials?.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)
    })

    it('should handle privateKey with passphrase', () => {
      const config = createTestConfig({ passphrase: TEST_PASSPHRASE })
      const { sshCreds } = processAuthAndCreateSession(config)

      expect(sshCreds.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)
      expect(sshCreds.passphrase).toBe(TEST_PASSPHRASE)

      const credentials = storedLogin(sshCreds)
      expect(credentials?.passphrase).toBe(TEST_PASSPHRASE)
    })

    it('should include both password and privateKey when both exist', () => {
      const config = createTestConfig({ password: TEST_PASSWORD })
      const { sshCreds } = processAuthAndCreateSession(config)

      // Both should be present
      expect(sshCreds.password).toBe(TEST_PASSWORD)
      expect(sshCreds.privateKey).toBe(TEST_SSH_PRIVATE_KEY_VALID)
    })
  })

  describe('Edge cases and validation', () => {
    it('should handle empty privateKey string', () => {
      const config = createTestConfig({ privateKey: '' })
      const hasCredentials = hasConfigCredentials(config)
      expect(hasCredentials).toBe(false)
    })

    it('should handle null privateKey', () => {
      const config = createTestConfig({ privateKey: null })
      const hasCredentials = hasConfigCredentials(config)
      expect(hasCredentials).toBe(false)
    })

    it('should reject credentials without authentication method', () => {
      const sessionCreds = {
        username: TEST_USERNAME,
        host: TEST_SSH.HOST,
        port: TEST_SSH.PORT
        // No password or privateKey
      }

      const credentials = storedLogin(sessionCreds)
      expect(credentials).toBeNull()
    })

    it('should handle custom SSH port with privateKey', () => {
      const config = createTestConfig({
        host: 'custom.host',
        port: TEST_PORTS.sshServerUnit
      })
      const { sshCreds } = processAuthAndCreateSession(config)

      expect(sshCreds.port).toBe(TEST_PORTS.sshServerUnit)

      const credentials = storedLogin(sshCreds, config)
      expect(credentials?.port).toBe(TEST_PORTS.sshServerUnit)
    })
  })

  describe('Regression tests for Issue #441', () => {
    it('should not return null when session has complete credentials with privateKey', () => {
      // This was the original bug - the stored credentials parsed to null
      const sessionCreds = {
        username: 'keyuser',
        host: TEST_IPS.PRIVATE_192_2_1,
        port: TEST_SSH.PORT,
        privateKey: TEST_SSH_PRIVATE_KEY_VALID
      }

      const credentials = storedLogin(sessionCreds)

      // Bug was: credentials === null
      // Fix: credentials should be valid
      expect(credentials).not.toBeNull()
      expect(credentials?.username).toBe('keyuser')
      expect(credentials?.privateKey).toBeTruthy()
    })

    it('should include host and port when creating session from config auth', () => {
      // This was the root cause - session data did not include host/port
      const config = createTestConfig({
        username: 'keyuser',
        host: TEST_IPS.PRIVATE_192_2_1
      })

      const { sshCreds } = processAuthAndCreateSession(config)

      // Bug was: host and port were missing
      // Fix: they should be present
      expect(sshCreds).toHaveProperty('host')
      expect(sshCreds).toHaveProperty('port')
      expect(sshCreds.host).toBe(TEST_IPS.PRIVATE_192_2_1)
      expect(sshCreds.port).toBe(TEST_SSH.PORT)
    })
  })
})
