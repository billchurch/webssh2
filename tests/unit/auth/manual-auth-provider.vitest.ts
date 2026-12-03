// tests/unit/auth/manual-auth-provider.vitest.ts

import { describe, it, expect } from 'vitest'
import { ManualAuthProvider } from '../../../app/auth/providers/manual-auth.provider.js'
import type { Credentials } from '../../../app/validation/credentials.js'
import { TEST_USERNAME, TEST_PASSWORD, TEST_SSH } from '../../test-constants.js'

const validCredentials = (): Credentials => ({
  username: TEST_USERNAME,
  password: TEST_PASSWORD,
  host: TEST_SSH.HOST,
  port: TEST_SSH.PORT
})

describe('ManualAuthProvider', () => {
  it('reports the manual auth method', () => {
    expect(new ManualAuthProvider().getAuthMethod()).toBe('manual')
  })

  it('is not authenticated before credentials are set', () => {
    const provider = new ManualAuthProvider()
    expect(provider.getCredentials()).toBeNull()
    expect(provider.isAuthenticated()).toBe(false)
  })

  it('is authenticated once valid credentials are set', () => {
    const provider = new ManualAuthProvider()
    const creds = validCredentials()
    provider.setCredentials(creds)
    expect(provider.getCredentials()).toEqual(creds)
    expect(provider.isAuthenticated()).toBe(true)
  })

  it('is not authenticated with incomplete credentials', () => {
    const provider = new ManualAuthProvider()
    provider.setCredentials({ username: TEST_USERNAME, host: TEST_SSH.HOST })
    expect(provider.isAuthenticated()).toBe(false)
  })
})
