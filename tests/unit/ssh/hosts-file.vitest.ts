// tests/unit/ssh/hosts-file.vitest.ts
// Parsing the hosts file, and when it is read again.

import { describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { createHostsFileLookup, normalizeHostName, parseHostsFile } from '../../../app/ssh/hosts-file.js'
import { TEST_IPS } from '../../test-constants.js'

describe('parseHostsFile', () => {
  it('maps names and aliases, without case, IPv4 and IPv6, in file order', () => {
    const table = parseHostsFile([
      '# comment line',
      `${TEST_IPS.PRIVATE_10}  Gate.Example.Test gate # trailing comment`,
      `${TEST_IPS.DOCUMENTATION_V6}\tgate.example.test.`,
      `${TEST_IPS.PRIVATE_10} gate`,
      'garbage line here',
      ''
    ].join('\n'))

    expect(table.get('gate.example.test')).toEqual([TEST_IPS.PRIVATE_10, TEST_IPS.DOCUMENTATION_V6])
    expect(table.get('gate')).toEqual([TEST_IPS.PRIVATE_10])
    expect(table.has('line')).toBe(false)
  })

  it('normalizes names like a lookup does', () => {
    expect(normalizeHostName(' Host.Example. ')).toBe('host.example')
  })
})

describe('createHostsFileLookup', () => {
  it('reads the file once, then again only after a second and only when it changed', async () => {
    let now = 0
    const stat = vi.spyOn(fs, 'stat').mockResolvedValue({ mtimeMs: 1, size: 10 } as Awaited<ReturnType<typeof fs.stat>>)
    const read = vi.spyOn(fs, 'readFile').mockResolvedValue(`${TEST_IPS.PRIVATE_10} a.test\n`)
    try {
      const lookup = createHostsFileLookup({ path: 'hosts', now: () => now })

      expect(await lookup('a.test')).toEqual([TEST_IPS.PRIVATE_10])
      // Within a second: answered from the cache, synchronously
      now = 500
      expect(lookup('A.TEST')).toEqual([TEST_IPS.PRIVATE_10])
      expect(stat).toHaveBeenCalledTimes(1)

      // After a second, unchanged: checked but not read
      now = 1500
      expect(await lookup('a.test')).toEqual([TEST_IPS.PRIVATE_10])
      expect(stat).toHaveBeenCalledTimes(2)
      expect(read).toHaveBeenCalledTimes(1)

      // Changed: read again
      stat.mockResolvedValue({ mtimeMs: 2, size: 12 } as Awaited<ReturnType<typeof fs.stat>>)
      read.mockResolvedValue(`${TEST_IPS.PRIVATE_172} a.test\n`)
      now = 3000
      expect(await lookup('a.test')).toEqual([TEST_IPS.PRIVATE_172])
    } finally {
      stat.mockRestore()
      read.mockRestore()
    }
  })

  it('treats a file it cannot read as empty', async () => {
    const lookup = createHostsFileLookup({ path: '/nonexistent/webssh2-hosts' })
    expect(await lookup('a.test')).toBeUndefined()
  })
})
