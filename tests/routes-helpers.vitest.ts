// tests/routes-helpers.test.ts
import { it, expect } from 'vitest'
import {
  resolveHeaderOverride,
  processEnvironmentVariables,
} from '../app/auth/auth-utils.js'

it('resolveHeaderOverride reads overrides from a GET-like source', () => {
  expect(resolveHeaderOverride({ header: 'Hello', headerBackground: 'blue' })).toEqual({
    text: 'Hello',
    background: 'blue',
  })
})

it('processEnvironmentVariables parses env var string into session.envVars', () => {
  const session: { envVars?: Record<string, string> } = {}
  processEnvironmentVariables({ env: 'FOO:bar,BAZ:qux' }, session, true)
  expect(session.envVars).toEqual({ FOO: 'bar', BAZ: 'qux' })
})

it('processEnvironmentVariables ignores env without credentials and clears stale values (#586)', () => {
  const session: { envVars?: Record<string, string> } = { envVars: { LANG: 'C' } }
  processEnvironmentVariables({ env: 'FOO:bar' }, session)
  expect(session.envVars).toBeUndefined()
})

it('processEnvironmentVariables clears stale values on a credentialed request without env (#586)', () => {
  const session: { envVars?: Record<string, string> } = { envVars: { LANG: 'C' } }
  processEnvironmentVariables({}, session, true)
  expect(session.envVars).toBeUndefined()
})
