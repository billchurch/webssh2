// tests/integration/test-host-keys.ts
// Host keys for the SSH servers built in the tests. ssh2's
// utils.generateKeyPairSync('ed25519') now and then writes an OpenSSH key
// that ssh2 itself can't parse back ("Malformed OpenSSH private key": the
// public key loses a leading zero byte), and the test server then fails to
// start. These helpers keep generating until both halves parse.

import { utils as sshUtils } from 'ssh2'

export type TestHostKeyType = 'ed25519' | 'rsa'

export interface TestHostKeyPair {
  /** The private key, OpenSSH format, for a server's `hostKeys` */
  readonly privateKey: string
  /** The public key, `<type> <base64 blob>` */
  readonly publicKey: string
  /** The public key blob, base64-encoded (as stored in the host key DB) */
  readonly publicBlob: string
}

const MAX_ATTEMPTS = 20
const RSA_BITS = 2048

const generate = (type: TestHostKeyType): { private: string; public: string } =>
  type === 'rsa'
    ? sshUtils.generateKeyPairSync('rsa', { bits: RSA_BITS })
    : sshUtils.generateKeyPairSync('ed25519')

const parses = (key: string): boolean => !(sshUtils.parseKey(key) instanceof Error)

/** A host key pair of `type` that ssh2 is known to parse */
export function generateTestHostKeyPair(type: TestHostKeyType = 'ed25519'): TestHostKeyPair {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const pair = generate(type)
    const publicBlob = pair.public.split(' ')[1]
    if (publicBlob !== undefined && parses(pair.private) && parses(pair.public)) {
      return { privateKey: pair.private, publicKey: pair.public, publicBlob }
    }
  }
  throw new Error(`no parseable ${type} host key after ${MAX_ATTEMPTS} attempts`)
}

/** A private host key of `type`, for a test SSH server's `hostKeys` */
export function generateTestHostKey(type: TestHostKeyType = 'ed25519'): string {
  return generateTestHostKeyPair(type).privateKey
}
