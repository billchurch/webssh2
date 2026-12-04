// app/config/algorithm-presets.ts
// Pure data module for SSH algorithm presets

/**
 * SSH algorithm configuration structure
 * @pure
 */
export interface Algorithms {
  cipher: string[]
  kex: string[]
  hmac: string[]
  compress: string[]
  serverHostKey: string[]
}

/**
 * Key exchange, cipher and MAC lists ordered strongest first. These are the
 * defaults (DEFAULT_SSH_ALGORITHMS takes them, issue #683) and the
 * `strongest-first` preset's lists, so the two can't drift. They hold every
 * algorithm the earlier defaults held, plus diffie-hellman-group16/18-sha512
 * (CNSA-approved DH groups), so a server that connected before still
 * connects. Order:
 *   1. CNSA 1.0 algorithms: ECDH on P-384 (then P-521), DH groups of
 *      8192/4096 bits with SHA-512, AES-256 (GCM before CTR), SHA-512 MACs
 *      (encrypt-then-MAC first).
 *   2. Other modern algorithms: curve25519, ChaCha20-Poly1305, AES-128,
 *      P-256, SHA-256 MACs.
 *   3. SHA-1 (group14-sha1 kex, hmac-sha1) and CBC last.
 * When ssh2 gains ML-KEM key exchange (#673), those methods go first.
 * @pure
 */
export const STRONGEST_FIRST_ORDER: {
  readonly cipher: readonly string[]
  readonly kex: readonly string[]
  readonly hmac: readonly string[]
} = {
  cipher: [
    'aes256-gcm@openssh.com',
    'aes256-gcm',
    'aes256-ctr',
    'chacha20-poly1305@openssh.com',
    'aes128-gcm@openssh.com',
    'aes128-gcm',
    'aes192-ctr',
    'aes128-ctr',
    'aes256-cbc',
  ],
  kex: [
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group18-sha512',
    'diffie-hellman-group16-sha512',
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group14-sha256',
    'diffie-hellman-group14-sha1',
  ],
  hmac: [
    'hmac-sha2-512-etm@openssh.com',
    'hmac-sha2-512',
    'hmac-sha2-256-etm@openssh.com',
    'hmac-sha2-256',
    'hmac-sha1-etm@openssh.com',
    'hmac-sha1',
  ],
}

/**
 * Predefined SSH algorithm presets for different security profiles
 * @pure
 */
export const ALGORITHM_PRESETS: Record<string, Algorithms> = {
  modern: {
    cipher: ['aes256-gcm@openssh.com', 'aes128-gcm@openssh.com', 'aes256-ctr', 'aes128-ctr'],
    kex: ['ecdh-sha2-nistp256', 'ecdh-sha2-nistp384', 'ecdh-sha2-nistp521'],
    hmac: ['hmac-sha2-256', 'hmac-sha2-512'],
    compress: ['none', 'zlib@openssh.com'],
    serverHostKey: ['ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'],
  },
  legacy: {
    cipher: ['aes256-cbc', 'aes192-cbc', 'aes128-cbc', '3des-cbc'],
    kex: ['diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1'],
    hmac: ['hmac-sha1', 'hmac-md5'],
    compress: ['none', 'zlib'],
    serverHostKey: ['ssh-rsa', 'ssh-dss'],
  },
  strict: {
    cipher: ['aes256-gcm@openssh.com'],
    kex: ['ecdh-sha2-nistp256'],
    hmac: ['hmac-sha2-256'],
    compress: ['none'],
    serverHostKey: ['ecdsa-sha2-nistp256'],
  },
  /**
   * CNSA 1.0 only (NSA advisory PP-26-4956, Appendix Table II). A server that
   * offers none of these in a category fails to connect; that is the point.
   * DH groups are 3072-bit or larger, so group14 (2048-bit) is excluded.
   */
  cnsa1: {
    cipher: ['aes256-gcm@openssh.com', 'aes256-ctr'],
    kex: ['ecdh-sha2-nistp384', 'diffie-hellman-group16-sha512', 'diffie-hellman-group18-sha512'],
    hmac: ['hmac-sha2-512-etm@openssh.com', 'hmac-sha2-512'],
    compress: ['none'],
    serverHostKey: ['ecdsa-sha2-nistp384', 'rsa-sha2-512'],
  },
  /**
   * The default kex, cipher and MAC lists (STRONGEST_FIRST_ORDER), and in
   * addition host keys ordered strongest first: ECDSA on P-384, then
   * rsa-sha2-512, P-521, ed25519, P-256, rsa-sha2-256, ssh-rsa last. That
   * host-key order is the only difference from the default, which keeps
   * its host-key order so a server with several host keys presents the
   * same key as before. Under this preset such a server may present a
   * different key, which host key verification treats as unknown.
   */
  'strongest-first': {
    cipher: [...STRONGEST_FIRST_ORDER.cipher],
    kex: [...STRONGEST_FIRST_ORDER.kex],
    hmac: [...STRONGEST_FIRST_ORDER.hmac],
    compress: ['none', 'zlib@openssh.com', 'zlib'],
    serverHostKey: [
      'ecdsa-sha2-nistp384',
      'rsa-sha2-512',
      'ecdsa-sha2-nistp521',
      'ssh-ed25519',
      'ecdsa-sha2-nistp256',
      'rsa-sha2-256',
      'ssh-rsa',
    ],
  },
}

/**
 * Outcome of resolving an `ssh.algorithms` source that may name a preset.
 * `warning` is set when a preset name was given but not recognized.
 */
export interface PresetResolution {
  readonly algorithms: Partial<Algorithms> | undefined
  readonly warning: string | undefined
}

const ALGORITHM_CATEGORIES: ReadonlyArray<keyof Algorithms> = [
  'cipher',
  'kex',
  'hmac',
  'compress',
  'serverHostKey',
]

/**
 * Copy a preset so callers can never mutate ALGORITHM_PRESETS.
 * @pure
 */
function clonePreset(preset: Algorithms): Algorithms {
  return {
    cipher: [...preset.cipher],
    kex: [...preset.kex],
    hmac: [...preset.hmac],
    compress: [...preset.compress],
    serverHostKey: [...preset.serverHostKey],
  }
}

/**
 * Apply the one precedence rule shared by config.json and the environment:
 * within a source, the preset supplies all five lists, and each explicit
 * per-category list overrides the preset's list for that category. An
 * unset or empty preset is ignored; an unknown or non-string preset name is
 * ignored with a warning.
 * @param presetName - The preset value from the source (may be any JSON value)
 * @param explicit - The per-category lists the same source sets explicitly
 * @pure
 */
export function resolveAlgorithmPreset(
  presetName: unknown,
  explicit: Partial<Algorithms>
): PresetResolution {
  if (presetName === undefined || presetName === '') {
    return { algorithms: undefined, warning: undefined }
  }

  const preset = typeof presetName === 'string' ? getAlgorithmPreset(presetName) : undefined
  if (preset === undefined) {
    const known = Object.keys(ALGORITHM_PRESETS).join(', ')
    const shown = typeof presetName === 'string' ? presetName : typeof presetName
    return {
      algorithms: undefined,
      warning: `unknown algorithm preset "${shown}" ignored; expected one of: ${known}`,
    }
  }

  const merged = clonePreset(preset)
  for (const category of ALGORITHM_CATEGORIES) {
    // eslint-disable-next-line security/detect-object-injection -- category is from a fixed keyof list
    const list = explicit[category]
    if (list !== undefined) {
      // eslint-disable-next-line security/detect-object-injection -- category is from a fixed keyof list
      merged[category] = list
    }
  }
  return { algorithms: merged, warning: undefined }
}

/**
 * Get algorithm preset by name
 * @param presetName - Name of the preset (modern, legacy, strict, cnsa1, strongest-first)
 * @returns Algorithm configuration or undefined if not found
 * @pure
 */
export function getAlgorithmPreset(presetName: string): Algorithms | undefined {
  const key = presetName.toLowerCase()
  // eslint-disable-next-line security/detect-object-injection -- own-key membership verified via Object.hasOwn
  return Object.hasOwn(ALGORITHM_PRESETS, key) ? ALGORITHM_PRESETS[key] : undefined
}

