// tests/unit/validation-ssh.test.ts

import { describe, it, expect } from 'vitest'
// Host, port and term parsing is tested in tests/unit/validation/ssh-target.vitest.ts
import { validatePrivateKey, isEncryptedKey } from '../../app/validation/ssh.js'
import {
  TEST_KEY_OPENSSH,
  TEST_KEY_RSA,
  TEST_KEY_EC,
  TEST_KEY_ENCRYPTED_RSA,
  TEST_KEY_ENCRYPTED_PKCS8,
  TEST_KEY_ENCRYPTED_OPENSSH,
  TEST_KEY_PLAIN
} from '../test-constants.js'

describe('SSH Validation Functions', () => {
  describe('validatePrivateKey', () => {
    it('should accept valid private key formats', () => {
      expect(validatePrivateKey(TEST_KEY_OPENSSH)).toBe(true)
      expect(validatePrivateKey(TEST_KEY_RSA)).toBe(true)
      expect(validatePrivateKey(TEST_KEY_EC)).toBe(true)
    })

    it('should reject invalid private keys', () => {
      expect(validatePrivateKey('')).toBe(false)
      expect(validatePrivateKey('not a key')).toBe(false)
      expect(validatePrivateKey('-----BEGIN PRIVATE KEY-----')).toBe(false)
      expect(validatePrivateKey('ssh-rsa AAAAB3...')).toBe(false) // Public key
    })
  })

  describe('isEncryptedKey', () => {
    it('should detect encrypted keys', () => {
      expect(isEncryptedKey(TEST_KEY_ENCRYPTED_RSA)).toBe(true)
      expect(isEncryptedKey(TEST_KEY_ENCRYPTED_PKCS8)).toBe(true)
      expect(isEncryptedKey(TEST_KEY_ENCRYPTED_OPENSSH)).toBe(true)
    })

    it('should detect unencrypted keys', () => {
      expect(isEncryptedKey(TEST_KEY_PLAIN)).toBe(false)
    })
  })
})