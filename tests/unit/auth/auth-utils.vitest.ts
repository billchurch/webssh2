import { describe, it, expect } from 'vitest'
import { TEST_USERNAME } from '../../test-constants.js'
import {
  processAuthParameters,
  resolveHeaderOverride,
  type AuthSession
} from '../../../app/auth/auth-utils.js'

describe('resolveHeaderOverride', () => {
  it('returns the override carried by a GET-like source', () => {
    expect(resolveHeaderOverride({ header: 'hello', headerBackground: 'green' }))
      .toEqual({ text: 'hello', background: 'green' })
  })

  it('drops an invalid GET background (#583)', () => {
    expect(resolveHeaderOverride({ headerBackground: 'url(https://example.test/p.png)' }))
      .toBeUndefined()
    expect(resolveHeaderOverride({ header: 'x', headerBackground: 'red;position:fixed' }))
      .toEqual({ text: 'x' })
  })

  it('drops an invalid POST background (#583)', () => {
    expect(resolveHeaderOverride({ 'header.background': 'red;position:fixed' })).toBeUndefined()
    expect(
      resolveHeaderOverride({
        'header.name': 'x',
        'header.background': 'url(https://example.test/p.png)'
      })
    ).toEqual({ text: 'x' })
  })

  it('drops a long invalid background (#583)', () => {
    expect(resolveHeaderOverride({ headerBackground: `red${' '.repeat(97)};position:fixed` }))
      .toBeUndefined()
  })

  it('gives no override for a source without header keys or no source', () => {
    expect(resolveHeaderOverride({ username: 'u' })).toBeUndefined()
    expect(resolveHeaderOverride(undefined)).toBeUndefined()
  })

  it('gives no override for legacy-only keys (#102)', () => {
    expect(resolveHeaderOverride({ 'header.color': 'blue' })).toBeUndefined()
    expect(resolveHeaderOverride({ headerStyle: 'bg-red-500' })).toBeUndefined()
  })
})

describe('processAuthParameters', () => {
  it('returns the header override and never writes it to the session (ADR 0007)', () => {
    const session: AuthSession = {}
    const result = processAuthParameters({ header: 'Prod', headerBackground: 'red' }, session)
    expect(result.headerOverride).toEqual({ text: 'Prod', background: 'red' })
    expect(session).toEqual({})
  })

  it('leaves a fresh session untouched for a request without credentials', () => {
    const session: AuthSession = {}
    processAuthParameters(
      {
        header: 'x',
        env: 'FOO:bar',
        mrhsession: 'A'.repeat(1000),
        allowreplay: 'true',
        sessionid: 'abc',
        sessionusername: TEST_USERNAME,
        userhash: 'h',
        replaydatestart: '2026-01-01',
        readyTimeout: '3000'
      },
      session
    )
    expect(Object.keys(session)).toEqual([])
  })

  it('stores nothing from recording or replay parameters on a credentialed request', () => {
    const session: AuthSession = {}
    processAuthParameters(
      {
        mrhsession: { nested: 'A'.repeat(1000) },
        allowreplay: 'true',
        readyTimeout: '3000',
        replaydatestart: '2026-01-01',
        replaydateend: '2026-01-02',
        replayexitcode: '0',
        replayexitsignal: 'SIGTERM',
        sessionid: 'abc',
        sessionusername: TEST_USERNAME,
        userhash: 'h'
      },
      session,
      { acceptEnv: true }
    )
    expect(Object.keys(session)).toEqual([])
  })

  it('stores env vars only with credentials (#586)', () => {
    const session: AuthSession = {}
    processAuthParameters({ env: 'FOO:bar' }, session, { acceptEnv: true })
    expect(session.envVars).toEqual({ FOO: 'bar' })
  })
})
