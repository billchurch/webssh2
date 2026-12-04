// tests/unit/config/default-ssh-algorithms.vitest.ts
// Issue #683: the default kex, cipher and MAC lists are ordered strongest
// first; the host-key and compression lists keep their earlier order.

import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { ALGORITHM_PRESETS, STRONGEST_FIRST_ORDER } from '../../../app/config/algorithm-presets.js'
import { DEFAULT_SSH_ALGORITHMS } from '../../../app/config/default-config.js'

type Category = 'kex' | 'cipher' | 'hmac' | 'serverHostKey' | 'compress'

// The defaults as they were before #683 (webssh2-server 6.2.1).
const PREVIOUS_DEFAULTS: Readonly<Record<Category, readonly string[]>> = {
  cipher: [
    'chacha20-poly1305@openssh.com',
    'aes128-gcm',
    'aes128-gcm@openssh.com',
    'aes256-gcm',
    'aes256-gcm@openssh.com',
    'aes128-ctr',
    'aes192-ctr',
    'aes256-ctr',
    'aes256-cbc',
  ],
  compress: ['none', 'zlib@openssh.com', 'zlib'],
  hmac: [
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha1-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha2-512',
    'hmac-sha1',
  ],
  kex: [
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group14-sha256',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group14-sha1',
  ],
  serverHostKey: [
    'ssh-ed25519',
    'rsa-sha2-512',
    'rsa-sha2-256',
    'ecdsa-sha2-nistp256',
    'ecdsa-sha2-nistp384',
    'ecdsa-sha2-nistp521',
    'ssh-rsa',
  ],
}

type Ssh2SupportedList =
  | 'SUPPORTED_KEX'
  | 'SUPPORTED_CIPHER'
  | 'SUPPORTED_MAC'
  | 'SUPPORTED_SERVER_HOST_KEY'
  | 'SUPPORTED_COMPRESSION'

// ssh2 ships its protocol constants as CommonJS only, so they are loaded
// with createRequire, as in algorithm-presets.vitest.ts.
const ssh2Constants = createRequire(import.meta.url)('ssh2/lib/protocol/constants.js') as Record<
  Ssh2SupportedList,
  string[]
>

const SSH2_SUPPORTED: Record<Category, string[]> = {
  kex: ssh2Constants.SUPPORTED_KEX,
  cipher: ssh2Constants.SUPPORTED_CIPHER,
  hmac: ssh2Constants.SUPPORTED_MAC,
  serverHostKey: ssh2Constants.SUPPORTED_SERVER_HOST_KEY,
  compress: ssh2Constants.SUPPORTED_COMPRESSION,
}

const CATEGORIES: Category[] = ['kex', 'cipher', 'hmac', 'serverHostKey', 'compress']
const REORDERED: Array<'kex' | 'cipher' | 'hmac'> = ['kex', 'cipher', 'hmac']

describe('DEFAULT_SSH_ALGORITHMS', () => {
  const strongestFirst = ALGORITHM_PRESETS['strongest-first']

  it.each(REORDERED)('takes the strongest-first %s list', (category) => {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    expect(DEFAULT_SSH_ALGORITHMS[category]).toEqual(STRONGEST_FIRST_ORDER[category])
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    expect(DEFAULT_SSH_ALGORITHMS[category]).toEqual(strongestFirst?.[category])
  })

  it('keeps the host-key and compression lists unchanged', () => {
    expect(DEFAULT_SSH_ALGORITHMS.serverHostKey).toEqual(PREVIOUS_DEFAULTS.serverHostKey)
    expect(DEFAULT_SSH_ALGORITHMS.compress).toEqual(PREVIOUS_DEFAULTS.compress)
  })

  it.each(CATEGORIES)('removes no %s algorithm from the earlier defaults', (category) => {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    expect(DEFAULT_SSH_ALGORITHMS[category]).toEqual(
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      expect.arrayContaining([...PREVIOUS_DEFAULTS[category]])
    )
  })

  it('adds only diffie-hellman-group16/18-sha512', () => {
    const added = CATEGORIES.flatMap((category) =>
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      DEFAULT_SSH_ALGORITHMS[category].filter((alg) => !PREVIOUS_DEFAULTS[category].includes(alg))
    )
    expect(added).toHaveLength(2)
    expect(added).toEqual(
      expect.arrayContaining(['diffie-hellman-group16-sha512', 'diffie-hellman-group18-sha512'])
    )
  })

  it.each(CATEGORIES)('names only %s algorithms ssh2 supports', (category) => {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    for (const alg of DEFAULT_SSH_ALGORITHMS[category]) {
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
      expect(SSH2_SUPPORTED[category]).toContain(alg)
    }
  })

  it('puts P-384 key exchange, AES-256-GCM and SHA-512 MACs first', () => {
    expect(DEFAULT_SSH_ALGORITHMS.kex[0]).toBe('ecdh-sha2-nistp384')
    expect(DEFAULT_SSH_ALGORITHMS.cipher[0]).toBe('aes256-gcm@openssh.com')
    expect(DEFAULT_SSH_ALGORITHMS.hmac[0]).toBe('hmac-sha2-512-etm@openssh.com')
  })

  it.each(REORDERED)('does not share its %s array with the preset', (category) => {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    expect(DEFAULT_SSH_ALGORITHMS[category]).not.toBe(STRONGEST_FIRST_ORDER[category])
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed list
    expect(DEFAULT_SSH_ALGORITHMS[category]).not.toBe(strongestFirst?.[category])
  })
})
