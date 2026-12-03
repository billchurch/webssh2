// tests/routes-helpers.test.ts
import { it, expect } from 'vitest'
import {
  processHeaderParameters,
  processEnvironmentVariables,
  processSessionRecordingParams,
} from '../app/auth/auth-utils.js'

it('processHeaderParameters sets session overrides from GET-like source', () => {
  const session: { headerOverride?: { text?: string; background?: string } } = {}
  processHeaderParameters(
    { header: 'Hello', headerBackground: 'blue' },
    session
  )
  expect(session.headerOverride).toEqual({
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

it('processSessionRecordingParams toggles replay and sets extras', () => {
  const session: {
    allowReplay?: boolean
    mrhSession?: string
    readyTimeout?: number
  } = {}
  processSessionRecordingParams(
    { allowreplay: 'true', mrhsession: 'abc', readyTimeout: '3000' },
    session
  )
  expect(session.allowReplay).toBe(true)
  expect(session.mrhSession).toBe('abc')
  expect(session.readyTimeout).toBe(3000)
})