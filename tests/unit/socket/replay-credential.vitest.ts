import { describe, expect, it, vi } from 'vitest'
import {
  buildReplayCredential,
  isReplayOffered,
  resolveReplay,
  type ReplayState
} from '../../../app/socket/adapters/replay-credential.js'
import type { SSH2Stream } from '../../../app/socket/adapters/service-socket-shared.js'
import { TEST_PASSWORD, TEST_OPERATOR_PASSWORD } from '../../test-constants.js'

const CONNECTION = 'conn-current'
const OTHER_CONNECTION = 'conn-previous'
const stream = { write: vi.fn() } as unknown as SSH2Stream

const stateWith = (overrides: Partial<ReplayState>): ReplayState => ({
  replayCredential: { kind: 'password', connectionId: CONNECTION, password: TEST_PASSWORD },
  connectionId: CONNECTION,
  shellStream: stream,
  shellConnectionId: CONNECTION,
  ...overrides
})

describe('buildReplayCredential', () => {
  it('keeps a password the client supplied, bound to its connection', () => {
    expect(buildReplayCredential({
      allowReplay: true,
      source: 'client',
      password: TEST_PASSWORD,
      connectionId: CONNECTION
    })).toEqual({ kind: 'password', connectionId: CONNECTION, password: TEST_PASSWORD })
  })

  it('never keeps a server-configured password', () => {
    const replay = buildReplayCredential({
      allowReplay: true,
      source: 'config',
      password: TEST_OPERATOR_PASSWORD,
      connectionId: CONNECTION
    })
    expect(replay).toEqual({ kind: 'server-credentials', connectionId: CONNECTION })
    expect(JSON.stringify(replay)).not.toContain(TEST_OPERATOR_PASSWORD)
    expect(isReplayOffered(replay)).toBe(false)
  })

  it('keeps nothing for a login without a password', () => {
    expect(buildReplayCredential({
      allowReplay: true,
      source: 'client',
      password: undefined,
      connectionId: CONNECTION
    })).toBeNull()
  })

  it('keeps nothing when replay is off', () => {
    expect(buildReplayCredential({
      allowReplay: false,
      source: 'client',
      password: TEST_PASSWORD,
      connectionId: CONNECTION
    })).toBeNull()
  })
})

describe('resolveReplay', () => {
  it('sends the current connection password into its own shell', () => {
    expect(resolveReplay(stateWith({}))).toEqual({ kind: 'send', password: TEST_PASSWORD, stream })
  })

  it('refuses server-configured credentials', () => {
    expect(resolveReplay(stateWith({
      replayCredential: { kind: 'server-credentials', connectionId: CONNECTION }
    }))).toEqual({ kind: 'refuse-server-credentials' })
  })

  it('has no password when the stored one belongs to an earlier connection', () => {
    expect(resolveReplay(stateWith({
      replayCredential: { kind: 'password', connectionId: OTHER_CONNECTION, password: TEST_PASSWORD }
    }))).toEqual({ kind: 'no-password' })
  })

  it('has no password when nothing is stored', () => {
    expect(resolveReplay(stateWith({ replayCredential: null }))).toEqual({ kind: 'no-password' })
  })

  it('has no shell when the open shell belongs to an earlier connection', () => {
    expect(resolveReplay(stateWith({ shellConnectionId: OTHER_CONNECTION }))).toEqual({ kind: 'no-shell' })
  })

  it('has no shell when none is open', () => {
    expect(resolveReplay(stateWith({ shellStream: null, shellConnectionId: null }))).toEqual({ kind: 'no-shell' })
  })
})
