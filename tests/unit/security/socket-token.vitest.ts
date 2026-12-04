// tests/unit/security/socket-token.vitest.ts
// Socket.IO handshake tokens: signed, and bound to a session that holds data

import { describe, it, expect } from 'vitest'
import {
  SOCKET_TOKEN_NONCE_BYTES,
  isWellFormedSocketToken,
  issueSocketToken,
  verifySocketToken,
  type SocketTokenContext
} from '../../../app/security/socket-token.js'
import { TEST_SECRET, TEST_SECRET_LONG } from '../../test-constants.js'

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0)
const MAX_AGE_MS = 60 * 60 * 1000

const issue = (nowMs = NOW): string => issueSocketToken(TEST_SECRET, nowMs)

const context = (overrides: Partial<SocketTokenContext> = {}): SocketTokenContext => ({
  sessionToken: undefined,
  sessionHasData: false,
  secret: TEST_SECRET,
  nowMs: NOW,
  maxAgeMs: MAX_AGE_MS,
  ...overrides
})

describe('issueSocketToken', () => {
  it('draws SOCKET_TOKEN_NONCE_BYTES (>= 128 bits) of randomness', () => {
    const sizes: number[] = []
    const token = issueSocketToken(TEST_SECRET, NOW, (size) => {
      sizes.push(size)
      return Buffer.alloc(size, 0xfb)
    })
    expect(sizes).toEqual([SOCKET_TOKEN_NONCE_BYTES])
    expect(SOCKET_TOKEN_NONCE_BYTES * 8).toBeGreaterThanOrEqual(128)
    expect(token.split('.')[2]).toBe(Buffer.alloc(SOCKET_TOKEN_NONCE_BYTES, 0xfb).toString('base64url'))
  })

  it('gives a different, well-formed token each time', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => issue()))
    expect(tokens.size).toBe(50)
    for (const token of tokens) {
      expect(isWellFormedSocketToken(token)).toBe(true)
    }
  })
})

describe('verifySocketToken on a session that holds data', () => {
  const token = issue()
  const withSession = context({ sessionToken: token, sessionHasData: true })

  it('accepts exactly the session token', () => {
    expect(verifySocketToken(token, withSession)).toEqual({ ok: true, value: 'session-token' })
  })

  it('accepts the session token even after the signed-token lifetime', () => {
    expect(verifySocketToken(token, { ...withSession, nowMs: NOW + 10 * MAX_AGE_MS })).toEqual({
      ok: true,
      value: 'session-token'
    })
  })

  it.each([
    ['another validly signed token', issue(), 'token-mismatch'],
    ['a prefix', token.slice(0, 10), 'token-mismatch'],
    ['a longer token', `${token}A`, 'token-mismatch'],
    ['nothing', undefined, 'missing-token'],
    ['a number', 1, 'missing-token'],
    ['an array', [token], 'missing-token'],
    ['invalid characters', `${token}=`, 'missing-token'],
    ['an oversized string', 'a'.repeat(500), 'missing-token']
  ])('rejects %s', (_label, presented, step) => {
    expect(verifySocketToken(presented, withSession)).toEqual({ ok: false, error: step })
  })

  it('rejects any token when the session holds data but no token', () => {
    expect(verifySocketToken(issue(), context({ sessionHasData: true }))).toEqual({
      ok: false,
      error: 'no-session-token'
    })
  })
})

describe('verifySocketToken on an empty session', () => {
  const token = issue()

  it('accepts an unexpired token signed with the same secret', () => {
    expect(verifySocketToken(token, context())).toEqual({ ok: true, value: 'signed-token' })
    expect(verifySocketToken(token, context({ nowMs: NOW + MAX_AGE_MS }))).toEqual({
      ok: true,
      value: 'signed-token'
    })
  })

  it('rejects an expired or future-dated token', () => {
    expect(verifySocketToken(token, context({ nowMs: NOW + MAX_AGE_MS + 1000 }))).toEqual({
      ok: false,
      error: 'token-expired'
    })
    expect(verifySocketToken(token, context({ nowMs: NOW - 5000 }))).toEqual({
      ok: false,
      error: 'token-expired'
    })
  })

  it('rejects a token signed with another secret, or when no secret is configured', () => {
    expect(verifySocketToken(token, context({ secret: TEST_SECRET_LONG }))).toEqual({
      ok: false,
      error: 'token-mismatch'
    })
    expect(verifySocketToken(token, context({ secret: undefined }))).toEqual({
      ok: false,
      error: 'token-mismatch'
    })
  })

  it('rejects tampered tokens', () => {
    const [version, issued, nonce, mac] = token.split('.')
    const later = (Number.parseInt(issued ?? '0', 36) + 3600).toString(36)
    const tampered = [
      `${version}.${later}.${nonce}.${mac}`,
      `${version}.${issued}.${nonce}x.${mac}`,
      `v2.${issued}.${nonce}.${mac}`,
      `${version}.${issued}.${nonce}`,
      `${token}.extra`,
      'v1.x.y.z'
    ]
    for (const value of tampered) {
      expect(verifySocketToken(value, context())).toEqual({ ok: false, error: 'token-mismatch' })
    }
  })
})
