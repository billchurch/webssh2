import { describe, expect, it } from 'vitest'

import {
  buildAttestationVerifyArgs,
  buildChecksumsUrl,
  CLIENT_CERT_IDENTITY,
  CLIENT_REPO,
  classifyFailure,
  MINIMUM_CLIENT_VERSION,
  parsePublicChecksumManifest,
  resolveClientVersionFromLockfile,
  validatePublicBundleEntries,
  validateClientVersion,
  withRetry,
  type PublicChecksum
} from '../../../scripts/lib/client-bundle-integrity.js'

const aLockfile = (overrides?: Record<string, unknown>): Record<string, unknown> => ({
  lockfileVersion: 3,
  packages: {
    'node_modules/webssh2_client': {
      version: '5.1.0',
      resolved: 'https://registry.npmjs.org/webssh2_client/-/webssh2_client-5.1.0.tgz',
      integrity: 'sha512-deadbeef'
    }
  },
  ...overrides
})

describe('validateClientVersion', () => {
  it('accepts a strict semver at or above the minimum floor', () => {
    const result = validateClientVersion('5.1.0')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toBe('5.1.0')
    }
  })

  it('accepts a version above the floor', () => {
    const result = validateClientVersion('5.2.3')
    expect(result.ok).toBe(true)
  })

  it('exposes 5.1.0 as the minimum client version', () => {
    expect(MINIMUM_CLIENT_VERSION).toBe('5.1.0')
  })

  it.each([
    ['below the floor (no checksums/attestation)', '5.0.0'],
    ['a prerelease/build-metadata version as non-strict', '5.1.0-beta.1'],
    ['a version carrying shell metacharacters', '5.1.0; rm -rf /'],
    ['a version attempting path traversal', '5.1.0/../../other-repo'],
    ['an empty string', '']
  ])('rejects %s', (_label, input) => {
    expect(validateClientVersion(input).ok).toBe(false)
  })
})

describe('resolveClientVersionFromLockfile', () => {
  it('extracts the webssh2_client version from a lockfile v3 packages entry', () => {
    const result = resolveClientVersionFromLockfile(aLockfile())
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toBe('5.1.0')
    }
  })

  it('rejects a lockfile older than version 3', () => {
    const result = resolveClientVersionFromLockfile(aLockfile({ lockfileVersion: 2 }))
    expect(result.ok).toBe(false)
  })

  it('rejects a lockfile missing the webssh2_client package entry', () => {
    const result = resolveClientVersionFromLockfile(aLockfile({ packages: {} }))
    expect(result.ok).toBe(false)
  })

  it('rejects a non-object input', () => {
    const result = resolveClientVersionFromLockfile('not-a-lockfile')
    expect(result.ok).toBe(false)
  })

  it('does not read inherited prototype properties as the package entry', () => {
    const result = resolveClientVersionFromLockfile(aLockfile({ packages: Object.create({ 'node_modules/webssh2_client': { version: '9.9.9' } }) }))
    expect(result.ok).toBe(false)
  })
})

describe('buildChecksumsUrl', () => {
  it('builds the v<version>-tagged release asset URL', () => {
    expect(buildChecksumsUrl('5.1.0')).toBe(
      'https://github.com/billchurch/webssh2_client/releases/download/v5.1.0/checksums.txt'
    )
  })
})

describe('buildAttestationVerifyArgs', () => {
  const args = buildAttestationVerifyArgs('checksums.txt')

  it('verifies the provided file', () => {
    expect(args.slice(0, 3)).toEqual(['attestation', 'verify', 'checksums.txt'])
  })

  it('pins the source repository', () => {
    const i = args.indexOf('--repo')
    expect(i).toBeGreaterThan(-1)
    expect(args[i + 1]).toBe(CLIENT_REPO)
  })

  it('pins the certificate identity to the release workflow on refs/heads/main (provenance, not just "an attestation exists")', () => {
    const i = args.indexOf('--cert-identity')
    expect(i).toBeGreaterThan(-1)
    expect(args[i + 1]).toBe(CLIENT_CERT_IDENTITY)
    expect(CLIENT_CERT_IDENTITY).toBe(
      'https://github.com/billchurch/webssh2_client/.github/workflows/release.yml@refs/heads/main'
    )
  })

  it('does not combine mutually exclusive signer flags (gh rejects --cert-identity with --signer-workflow)', () => {
    expect(args).not.toContain('--signer-workflow')
    expect(args).not.toContain('--signer-repo')
    expect(args).not.toContain('--cert-identity-regex')
  })
})

describe('parsePublicChecksumManifest', () => {
  const hashA = 'a'.repeat(64)
  const hashB = 'b'.repeat(64)
  const checksums = [
    '# webssh2_client v5.1.0 SHA-256 checksums',
    `${hashA}  client-public.zip`,
    `${hashA}  public/index.html`,
    `${hashB}  public/assets/app.js`,
    '',
    `${hashB}  some/other/path`
  ].join('\n')

  it('parses only strict public/ bundle records', () => {
    const result = parsePublicChecksumManifest(checksums)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.map((entry) => entry.path)).toEqual([
        'public/index.html',
        'public/assets/app.js'
      ])
    }
  })

  it('rejects a manifest with no public files', () => {
    expect(parsePublicChecksumManifest(`${hashA}  client-public.zip`).ok).toBe(false)
  })

  it.each([
    [`${hashA}  public/../entrypoint.js`, 'path traversal'],
    [String.raw`${hashA}  public/assets\app.js`, 'backslash path'],
    [`${hashA}  public/app\u0001.js`, 'control character'],
    [`short  public/app.js`, 'malformed digest'],
    [[`${hashA}  public/app.js`, `${hashB}  public/app.js`].join('\n'), 'duplicate path']
  ])('rejects %s (%s)', (manifest) => {
    expect(parsePublicChecksumManifest(manifest).ok).toBe(false)
  })
})

function manifestFor(...paths: string[]): readonly PublicChecksum[] {
  const text = paths.map((path, index) => `${String(index).padStart(64, 'a')}  ${path}`).join('\n')
  const result = parsePublicChecksumManifest(text)
  if (!result.ok) {
    throw new Error(result.error)
  }
  return result.value
}

describe('validatePublicBundleEntries', () => {
  const manifest = manifestFor('public/client.htm', 'public/assets/app.js')
  const installed = [
    { path: 'public/client.htm', type: 'file' },
    { path: 'public/assets', type: 'directory' },
    { path: 'public/assets/app.js', type: 'file' }
  ] as const

  it('accepts the exact attested regular-file tree', () => {
    expect(validatePublicBundleEntries(manifest, installed).ok).toBe(true)
  })

  it('rejects an unlisted executable file', () => {
    const result = validatePublicBundleEntries(manifest, [
      ...installed,
      { path: 'public/assets/entrypoint.js', type: 'file' }
    ])
    expect(result.ok).toBe(false)
  })

  it('rejects symlinks without following their targets', () => {
    const result = validatePublicBundleEntries(manifest, [
      ...installed,
      { path: 'public/assets/escape.js', type: 'symlink' }
    ])
    expect(result.ok).toBe(false)
  })

  it('rejects a missing attested file', () => {
    expect(validatePublicBundleEntries(manifest, installed.slice(0, 2)).ok).toBe(false)
  })
})

describe('classifyFailure', () => {
  // Tamper reasons must fail closed; outage reasons route to the override path.
  it.each([
    ['attestation-verification-failed', 'tamper'],
    ['checksum-mismatch', 'tamper'],
    ['asset-missing', 'tamper'],
    ['signature-invalid', 'tamper'],
    ['network-unreachable', 'outage'],
    ['rate-limited', 'outage'],
    ['server-error', 'outage']
  ] as const)('classifies %s as %s', (reason, expected) => {
    expect(classifyFailure(reason)).toBe(expected)
  })
})

const noSleep = (): Promise<void> => Promise.resolve()

describe('withRetry', () => {
  it('returns the value on first success without sleeping', async () => {
    const sleeps: number[] = []
    const value = await withRetry(() => Promise.resolve('ok'), {
      attempts: 3,
      baseDelayMs: 100,
      sleep: (ms) => {
        sleeps.push(ms)
        return Promise.resolve()
      }
    })
    expect(value).toBe('ok')
    expect(sleeps).toEqual([])
  })

  it('retries a throwing operation and succeeds on a later attempt', async () => {
    let attempts = 0
    const value = await withRetry(
      () => {
        attempts += 1
        if (attempts < 3) {
          return Promise.reject(new Error('transient'))
        }
        return Promise.resolve('recovered')
      },
      { attempts: 3, baseDelayMs: 100, sleep: noSleep }
    )
    expect(value).toBe('recovered')
    expect(attempts).toBe(3)
  })

  it('uses exponential backoff between attempts', async () => {
    const sleeps: number[] = []
    await expect(
      withRetry(() => Promise.reject(new Error('down')), {
        attempts: 3,
        baseDelayMs: 100,
        sleep: (ms) => {
          sleeps.push(ms)
          return Promise.resolve()
        }
      })
    ).rejects.toThrow('down')
    expect(sleeps).toEqual([100, 200])
  })

  it('rethrows the last error after exhausting attempts', async () => {
    let attempts = 0
    await expect(
      withRetry(
        () => {
          attempts += 1
          return Promise.reject(new Error(`fail-${attempts}`))
        },
        { attempts: 2, baseDelayMs: 1, sleep: noSleep }
      )
    ).rejects.toThrow('fail-2')
    expect(attempts).toBe(2)
  })

  it('does not retry when shouldRetry returns false', async () => {
    let attempts = 0
    await expect(
      withRetry(
        () => {
          attempts += 1
          return Promise.reject(new Error('tamper'))
        },
        {
          attempts: 5,
          baseDelayMs: 1,
          sleep: noSleep,
          shouldRetry: () => false
        }
      )
    ).rejects.toThrow('tamper')
    expect(attempts).toBe(1)
  })
})
