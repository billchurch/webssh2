/**
 * The Vite dev server's file and host rules (client/src/vite.config.js),
 * checked against a real Vite dev server: denied names stay denied in any
 * letter case, and unsafe allowedHosts stop the server from starting.
 */

import { after, before, describe, it } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createServer, resolveConfig } from 'vite'

const here = path.dirname(fileURLToPath(import.meta.url))
const configFile = path.resolve(here, '../client/src/vite.config.js')
// Inside fsAllow (Vite's dependency cache directory), and ignored by git.
const fixtureDir = path.resolve(
  here,
  `../node_modules/.vite/dev-server-config-test-${process.pid}`
)

const DENIED = [
  'CONFIG.JSON',
  'config.json',
  '.ENV',
  '.env.local',
  '.ENVRC',
  'id_github',
  'ID_RSA',
  'server.KEY',
  '.netrc',
  'credentials.json',
  'local.env'
]
const SERVED = ['notes.txt']

describe('dev server fs.deny', () => {
  let server
  let base

  before(async () => {
    fs.mkdirSync(fixtureDir, { recursive: true })
    for (const name of [...DENIED, ...SERVED]) {
      fs.writeFileSync(path.join(fixtureDir, name), 'fixture\n')
    }
    server = await createServer({
      configFile,
      mode: 'development',
      logLevel: 'silent',
      server: { port: 0, strictPort: false, host: '127.0.0.1' },
      optimizeDeps: { noDiscovery: true, include: [] }
    })
    await server.listen()
    const { port } = server.httpServer.address()
    base = `http://127.0.0.1:${port}`
  })

  after(async () => {
    await server?.close()
    fs.rmSync(fixtureDir, { recursive: true, force: true })
  })

  const statusOf = async (name, query = '') => {
    const url = `${base}/@fs${path.join(fixtureDir, name)}${query}`
    const res = await fetch(url)
    await res.arrayBuffer()
    return res.status
  }

  for (const name of DENIED) {
    it(`refuses ${name}`, async () => {
      assert.strictEqual(await statusOf(name), 403)
      assert.strictEqual(await statusOf(name, '?raw'), 403)
    })
  }

  for (const name of SERVED) {
    it(`serves ${name} (control)`, async () => {
      assert.strictEqual(await statusOf(name), 200)
    })
  }

  it('refuses a file outside fs.allow', async () => {
    const outside = path.resolve(here, '../package.json')
    const res = await fetch(`${base}/@fs${outside}`)
    await res.arrayBuffer()
    assert.strictEqual(res.status, 403)
  })
})

describe('dev server allowedHosts', () => {
  const VAR = '__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS'

  const resolveWith = async (value) => {
    const saved = process.env[VAR]
    process.env[VAR] = value
    try {
      return await resolveConfig(
        { configFile, logLevel: 'silent' },
        'serve',
        'development'
      )
    } finally {
      if (saved === undefined) {
        delete process.env[VAR]
      } else {
        process.env[VAR] = saved
      }
    }
  }

  it('refuses to start when Vite would accept any rebinding name', async () => {
    for (const value of ['.', '.com', 'dev.lan:3000']) {
      await assert.rejects(resolveWith(value), /Refusing to start/, value)
    }
  })

  it('starts with a safe extra host', async () => {
    const config = await resolveWith('dev.lan')
    assert.ok(config.server.allowedHosts.includes('dev.lan'))
  })

  it('keeps the port fixed', async () => {
    const config = await resolveConfig(
      { configFile, logLevel: 'silent' },
      'serve',
      'development'
    )
    assert.strictEqual(config.server.strictPort, true)
    assert.strictEqual(config.server.port, 3000)
  })
})
