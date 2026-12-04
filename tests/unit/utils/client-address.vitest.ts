// tests/unit/utils/client-address.vitest.ts
// The client address of a socket follows Express's `trust proxy` rules:
// X-Forwarded-For counts only when the TCP peer is a trusted proxy, and a
// malformed header falls back to the peer address.

import { describe, expect, it } from 'vitest'
import {
  createClientAddressResolver,
  getClientAddressResolver
} from '../../../app/utils/client-address.js'
import { TEST_IPS, TEST_NETWORK } from '../../test-constants.js'

const PEER = TEST_NETWORK.HANDSHAKE_IP
const CLIENT = TEST_NETWORK.FORWARDED_IP
const OTHER = TEST_NETWORK.CLIENT_CONTEXT_IP

describe('createClientAddressResolver', () => {
  it('ignores X-Forwarded-For when no proxy is trusted', () => {
    for (const setting of [undefined, false, 0, []]) {
      const resolve = createClientAddressResolver(setting)
      expect(resolve({ peerAddress: PEER, forwardedFor: CLIENT })).toEqual({
        address: PEER,
        peerTrusted: false
      })
    }
  })

  it('ignores X-Forwarded-For from a peer outside the trusted list', () => {
    const resolve = createClientAddressResolver([TEST_IPS.PRIVATE_10])
    expect(resolve({ peerAddress: PEER, forwardedFor: CLIENT })).toEqual({
      address: PEER,
      peerTrusted: false
    })
  })

  it('takes the forwarded address from a trusted peer', () => {
    const resolve = createClientAddressResolver([PEER])
    expect(resolve({ peerAddress: PEER, forwardedFor: CLIENT })).toEqual({
      address: CLIENT,
      peerTrusted: true
    })
  })

  it('takes the rightmost untrusted entry, as Express does', () => {
    // The client wrote OTHER itself; the trusted proxy appended CLIENT
    const resolve = createClientAddressResolver([PEER])
    expect(resolve({ peerAddress: PEER, forwardedFor: `${OTHER}, ${CLIENT}` }).address).toBe(CLIENT)
  })

  it('applies a hop count', () => {
    const resolve = createClientAddressResolver(1)
    expect(resolve({ peerAddress: PEER, forwardedFor: `${OTHER}, ${CLIENT}` }).address).toBe(CLIENT)
  })

  it('joins repeated headers before resolving', () => {
    const resolve = createClientAddressResolver(1)
    expect(resolve({ peerAddress: PEER, forwardedFor: [OTHER, CLIENT] }).address).toBe(CLIENT)
  })

  it.each([
    ['empty', ''],
    ['comma only', ','],
    ['commas and spaces', ' , , '],
    ['not an address', 'not-an-ip'],
    ['an address followed by junk', `${CLIENT} junk`]
  ])('falls back to the peer address for a %s header from a trusted peer', (_label, header) => {
    const resolve = createClientAddressResolver(true)
    expect(resolve({ peerAddress: PEER, forwardedFor: header })).toEqual({
      address: PEER,
      peerTrusted: true
    })
  })

  it('uses the peer address when a trusted peer sends no header', () => {
    const resolve = createClientAddressResolver(true)
    expect(resolve({ peerAddress: PEER }).address).toBe(PEER)
  })

  it('accepts an IPv6 forwarded address', () => {
    const resolve = createClientAddressResolver(true)
    expect(resolve({ peerAddress: PEER, forwardedFor: TEST_IPS.DOCUMENTATION_V6 }).address).toBe(
      TEST_IPS.DOCUMENTATION_V6
    )
  })
})

describe('getClientAddressResolver', () => {
  it('builds one resolver per HTTP config object', () => {
    const http = { trustProxy: [PEER] }
    expect(getClientAddressResolver(http)).toBe(getClientAddressResolver(http))
  })
})
