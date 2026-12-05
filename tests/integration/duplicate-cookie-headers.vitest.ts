// tests/integration/duplicate-cookie-headers.vitest.ts
// The answer to a request with two session cookies must fit behind a proxy:
// nginx's default proxy_buffer_size is 4 KB for all response headers, and
// a larger answer is a 502 for good (the browser never sees the expiries).
// The page must also still be served when a copy cannot be expired.

import { afterEach, describe, expect, it } from 'vitest'
import { createServer, request as httpRequest, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createAppAsync } from '../../app/app.js'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { DEFAULTS } from '../../app/constants/index.js'
import { EXPIRY_HEADER_BUDGET_BYTES } from '../../app/security/session-cookie-guard.js'
import {
  TEST_NETWORK,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const PROXY_HEADER_BUFFER_BYTES = 4096
const COOKIE = DEFAULTS.SESSION_COOKIE_NAME
const CONFIG_BLOCK = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/

// Long but valid DNS labels: a long Host and a long host in the path
const LONG_LABEL = 'a'.repeat(63)
const LONG_HOST_HEADER = `${LONG_LABEL}.${'b'.repeat(63)}.${'c'.repeat(63)}.example.com`
const LONG_TARGET = `${'d'.repeat(63)}.${'e'.repeat(63)}.example.com`

const servers: HttpServer[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => {
            resolve()
          })
        })
    )
  )
})

interface RawResponse {
  readonly status: number
  readonly headerBytes: number
  readonly setCookies: string[]
  readonly body: string
}

const startServer = async (allowedHosts: string[]): Promise<number> => {
  const secret: string = TEST_SESSION_SECRET_VALID
  const config = createDefaultConfig(secret)
  config.ssh.basicAuthAllowedHosts = allowedHosts
  const { app } = createAppAsync(config)
  const server = createServer(app)
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  return (server.address() as AddressInfo).port
}

/** GET over plain HTTP, measuring the response head as a proxy buffers it. */
const get = (port: number, path: string, headers: Record<string, string>): Promise<RawResponse> =>
  new Promise((resolve, reject) => {
    const req = httpRequest({ host: TEST_NETWORK.LOOPBACK_IP, port, path, headers }, (res) => {
      const statusLine = `HTTP/1.1 ${res.statusCode ?? 0} ${res.statusMessage ?? ''}\r\n`.length
      let headerBytes = statusLine + 2
      // rawHeaders alternates names and values; each line is "name: value\r\n"
      const separatorBytes = ': \r\n'.length
      headerBytes += res.rawHeaders.reduce((sum, part) => sum + part.length, 0)
      headerBytes += (res.rawHeaders.length / 2) * separatorBytes
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })
      res.on('end', () => {
        const raw = res.headers['set-cookie'] ?? []
        resolve({
          status: res.statusCode ?? 0,
          headerBytes,
          setCookies: raw,
          body: Buffer.concat(chunks).toString('utf8')
        })
      })
    })
    req.on('error', reject)
    req.end()
  })

const userPass = [TEST_USERNAME, TEST_PASSWORD].join(':')
const basicAuth = `Basic ${Buffer.from(userPass).toString('base64')}`

describe('response to a request with two session cookies', () => {
  it('keeps every response header under 4 KB, worst case', async () => {
    const port = await startServer([LONG_TARGET])
    const res = await get(port, `/ssh/host/${LONG_TARGET}/?port=${TEST_SSH.PORT}`, {
      Host: LONG_HOST_HEADER,
      Authorization: basicAuth,
      Cookie: `${COOKIE}=s%3Aplanted.copy; ${COOKIE}=s%3Agateway.copy`
    })

    expect(res.status).toBe(200)
    expect(res.headerBytes).toBeLessThan(PROXY_HEADER_BUFFER_BYTES)
    const expiries = res.setCookies.filter((cookie) => cookie.startsWith(`${COOKIE}=;`))
    expect(expiries.length).toBeGreaterThan(0)
    const expiryBytes = expiries.reduce((sum, cookie) => sum + `Set-Cookie: ${cookie}\r\n`.length, 0)
    expect(expiryBytes).toBeLessThanOrEqual(EXPIRY_HEADER_BUDGET_BYTES)
    // No Path is taken from the long request path
    for (const cookie of expiries) {
      expect(cookie).not.toContain(LONG_TARGET)
    }
  })

  it('still serves the page when the planted copy is out of reach', async () => {
    const port = await startServer([TEST_SSH.HOST])
    // A copy on /ssh/host/<host> is not on the list of expired paths: the
    // browser keeps sending both, and every page load must still work
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await get(port, `/ssh/host/${TEST_SSH.HOST}`, {
        Authorization: basicAuth,
        Cookie: `${COOKIE}=s%3Aplanted.copy; ${COOKIE}=s%3Agateway.copy`
      })
      expect(res.status).toBe(200)
      const block = CONFIG_BLOCK.exec(res.body)?.[1] ?? '{}'
      expect((JSON.parse(block) as { autoConnect?: boolean }).autoConnect).toBe(true)
    }
  })
})
