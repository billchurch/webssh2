// tests/integration/test-host-keys.ts
// Host keys for the SSH servers built in the tests. ssh2's
// utils.generateKeyPairSync('ed25519') now and then writes an OpenSSH key
// that ssh2 itself can't parse back ("Malformed OpenSSH private key": the
// encoded public key is 31 bytes, not 32; 72 of 20,000 keys with ssh2
// 1.17.0), and the test server then fails to start. These helpers keep
// generating until both halves parse.

import { utils as sshUtils } from 'ssh2'

export type TestHostKeyType = 'ed25519' | 'rsa'

export interface TestHostKeyPair {
  /** The private key, OpenSSH format, for a server's `hostKeys` */
  readonly privateKey: string
  /** The public key blob, base64-encoded (as stored in the host key DB) */
  readonly publicBlob: string
}

/** ssh2's key pair shape: `public` is `<type> <base64 blob>` */
export interface RawKeyPair {
  readonly private: string
  readonly public: string
}

export type RawKeyPairGenerator = (type: TestHostKeyType) => RawKeyPair

export const MAX_HOST_KEY_ATTEMPTS = 20
const RSA_BITS = 2048

const generateRawKeyPair: RawKeyPairGenerator = (type) =>
  type === 'rsa'
    ? sshUtils.generateKeyPairSync('rsa', { bits: RSA_BITS })
    : sshUtils.generateKeyPairSync('ed25519')

const parses = (key: string): boolean => !(sshUtils.parseKey(key) instanceof Error)

/** A host key pair of `type` that ssh2 is known to parse */
export function generateTestHostKeyPair(
  type: TestHostKeyType = 'ed25519',
  generate: RawKeyPairGenerator = generateRawKeyPair
): TestHostKeyPair {
  for (let attempt = 0; attempt < MAX_HOST_KEY_ATTEMPTS; attempt += 1) {
    const pair = generate(type)
    const publicBlob = pair.public.split(' ')[1]
    if (publicBlob !== undefined && parses(pair.private) && parses(pair.public)) {
      return { privateKey: pair.private, publicBlob }
    }
  }
  throw new Error(`no parseable ${type} host key after ${MAX_HOST_KEY_ATTEMPTS} attempts`)
}

/** A private ed25519 host key, for a test SSH server's `hostKeys` */
export function generateTestHostKey(): string {
  return generateTestHostKeyPair('ed25519').privateKey
}
