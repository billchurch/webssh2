// tests/unit/auth/manual-auth-provider.vitest.ts

import { describe, it, expect } from 'vitest'
import { ManualAuthProvider } from '../../../app/auth/providers/manual-auth.provider.js'
import { createTestLogin } from '../../test-utils.js'
import { TEST_USERNAME, TEST_PASSWORD, TEST_SSH } from '../../test-constants.js'

describe('ManualAuthProvider', () => {
  it('reports the manual auth method', () => {
    expect(new ManualAuthProvider().getAuthMethod()).toBe('manual')
  })

  it('is not authenticated before a login is set', () => {
    const provider = new ManualAuthProvider()
    expect(provider.getCredentials()).toBeNull()
    expect(provider.isAuthenticated()).toBe(false)
  })

  it('is authenticated once a parsed login is set', () => {
    const provider = new ManualAuthProvider()
    const login = createTestLogin({
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
    })
    provider.setCredentials(login)
    expect(provider.getCredentials()).toBe(login)
    expect(provider.isAuthenticated()).toBe(true)
  })
})
