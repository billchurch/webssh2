// tests/integration/dns-hosts-and-bursts.vitest.ts
// Name lookups that worked before bounded resolution must keep working:
// - a dotted name only /etc/hosts knows, while DNS fails (SERVFAIL, no answer);
// - a DNS answer that takes a few seconds;
// - many simultaneous logins from one address (NAT, an untrusted proxy).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBoundedResolver } from '../../app/ssh/bounded-resolver.js'
import type { ResolvedHost } from '../../app/ssh/hostname-resolver.js'
import type { Result } from '../../app/types/result.js'
import { DNS_DEFAULTS } from '../../app/constants/index.js'
import { TEST_IPS } from '../test-constants.js'
import { startFakeDnsServer, type FakeDnsEntry, type FakeDnsServer } from '../fake-dns-server.js'

const CLIENT = '198.51.100.40'
const HOSTS_NAME = 'hosts-only.lab'
const SLOW_ANSWER_NAME = 'slow-answer.test'
const BURST_NAME = 'burst-target.test'
const BURST_SIZE = 20

const zone = (name: string): FakeDnsEntry | undefined => {
  if (name === HOSTS_NAME) {
    return { kind: 'servfail' }
  }
  if (name === 'silent-hosts.lab') {
    return { kind: 'silent' }
  }
  if (name === SLOW_ANSWER_NAME) {
    return { kind: 'answer', ipv4: [TEST_IPS.PRIVATE_10], delayMs: 3000 }
  }
  if (name === BURST_NAME) {
    return { kind: 'answer', ipv4: [TEST_IPS.PRIVATE_10], delayMs: 50 }
  }
  return undefined
}

const addressesOf = (result: Result<ResolvedHost>): string[] => (result.ok ? result.value.addresses : [])

describe('lookups that must keep working', () => {
  let server: FakeDnsServer
  let dir: string
  let hostsFile: string

  beforeEach(async () => {
    server = await startFakeDnsServer(zone)
    dir = await mkdtemp(join(tmpdir(), 'webssh2-hosts-'))
    hostsFile = join(dir, 'hosts')
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file in this test's own temp directory
    await writeFile(
      hostsFile,
      [
        '# test hosts file',
        `${TEST_IPS.LOCALHOST} localhost`,
        `${TEST_IPS.PRIVATE_10}\tHosts-Only.Lab   alias.lab # comment`,
        `${TEST_IPS.DOCUMENTATION_V6} hosts-only.lab`,
        `${TEST_IPS.PRIVATE_10_ALT} silent-hosts.lab`,
        'not-an-address broken.lab',
        ''
      ].join('\n')
    )
  })

  afterEach(async () => {
    await server.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('answers a dotted /etc/hosts name while DNS answers SERVFAIL or nothing', async () => {
    const lookup = vi.fn()
    const resolver = createBoundedResolver({ servers: [server.address], hostsFile, lookup, timeoutMs: 3000 })

    expect(addressesOf(await resolver(HOSTS_NAME, CLIENT))).toEqual([
      TEST_IPS.PRIVATE_10,
      TEST_IPS.DOCUMENTATION_V6
    ])
    expect(addressesOf(await resolver('ALIAS.lab.', CLIENT))).toEqual([TEST_IPS.PRIVATE_10])
    expect(addressesOf(await resolver('silent-hosts.lab', CLIENT))).toEqual([TEST_IPS.PRIVATE_10_ALT])
    // A hit asks neither DNS nor the system resolver
    expect(server.queries).toEqual([])
    expect(lookup).not.toHaveBeenCalled()
  })

  it('reads the hosts file again when it changes', async () => {
    const resolver = createBoundedResolver({ servers: [server.address], hostsFile, timeoutMs: 3000 })
    expect(addressesOf(await resolver('alias.lab', CLIENT))).toEqual([TEST_IPS.PRIVATE_10])

    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file in this test's own temp directory
    await writeFile(hostsFile, `${TEST_IPS.PRIVATE_172} alias.lab\n`)
    const later = new Date(Date.now() + 5000)
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file in this test's own temp directory
    await utimes(hostsFile, later, later)
    // Changes are noticed within a second
    await new Promise((resolve) => setTimeout(resolve, 1100))

    expect(addressesOf(await resolver('alias.lab', CLIENT))).toEqual([TEST_IPS.PRIVATE_172])
  })

  it('waits long enough for a DNS answer that takes 3 s', async () => {
    expect(DNS_DEFAULTS.ATTEMPT_TIMEOUT_MS).toBe(5000)
    const resolver = createBoundedResolver({ servers: [server.address], hostsFile, tries: 1 })

    const started = Date.now()
    const result = await resolver(SLOW_ANSWER_NAME, CLIENT)

    expect(addressesOf(result)).toEqual([TEST_IPS.PRIVATE_10])
    expect(Date.now() - started).toBeLessThan(4500)
  }, 10_000)

  it(`resolves ${BURST_SIZE} simultaneous logins from one address, dotted and short`, async () => {
    const lookup = vi.fn((hostname: string) =>
      new Promise<Result<ResolvedHost>>((resolve) => {
        setTimeout(() => {
          resolve({ ok: true, value: { hostname, addresses: [TEST_IPS.PRIVATE_10] } })
        }, 20)
      }))
    const resolver = createBoundedResolver({ servers: [server.address], hostsFile, lookup })

    const dotted = await Promise.all(
      Array.from({ length: BURST_SIZE }, () => resolver(BURST_NAME, CLIENT)))
    const short = await Promise.all(
      Array.from({ length: BURST_SIZE }, () => resolver('sshd-pw', CLIENT)))

    for (const result of [...dotted, ...short]) {
      expect(addressesOf(result)).toEqual([TEST_IPS.PRIVATE_10])
    }
  })
})
