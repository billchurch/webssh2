// tests/integration/socket-origin-check.vitest.ts
// Socket.IO handshakes (WebSocket and polling, SSH and telnet servers): a
// browser handshake is accepted only from an origin listed in http.origins
// or with the session-bound token the gateway put in its own page.

import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createAppAsync } from '../../app/app.js'
import { configureSocketIO, configureTelnetNamespace } from '../../app/io.js'
import { createCorsConfig, createDefaultConfig } from '../../app/config/config-processor.js'
import { DEFAULTS, TELNET_DEFAULTS } from '../../app/constants/index.js'
import type { StructuredLogger, StructuredLogInput } from '../../app/logging/structured-logger.js'
import type { Config } from '../../app/types/config.js'
import { ok } from '../../app/utils/result.js'
import { getConfig } from '../../app/config.js'
import { startHostRewritingProxy, type HostRewritingProxy } from '../support/host-rewriting-proxy.js'
import {
  TEST_NETWORK,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const FOREIGN_ORIGIN = 'https://evil.example'
const PORTAL_ORIGIN = 'https://portal.example.com'
const PROXY_FORWARDED_HOST = 'localhost'
const HANDSHAKE_TIMEOUT_MS = 3000
const CONFIG_BLOCK = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/
// A Basic Auth login to an allowed host stores credentials, so this page
// load creates a stored session and gets a session token. (Page options
// such as ?header= are not stored in the session.)
const SESSION_PAGE = `/ssh/host/${TEST_SSH.HOST}`
const BASIC_USER_PASS = Buffer.from([TEST_USERNAME, TEST_PASSWORD].join(':')).toString('base64')
const BASIC_AUTH = `Basic ${BASIC_USER_PASS}`

type LogEntry = Omit<StructuredLogInput, 'level'>
type Transport = 'websocket' | 'polling'
type HandshakeOutcome = 'connected' | 'refused'

interface Harness {
  readonly baseUrl: string
  readonly warnings: LogEntry[]
}

interface PageSession {
  readonly cookie: string
  readonly token: string
}

interface HandshakeOptions {
  readonly path?: string
  readonly transport?: Transport
  readonly headers?: Record<string, string>
  readonly token?: string
  readonly baseUrl?: string
}

const servers: HttpServer[] = []
const proxies: HostRewritingProxy[] = []
const clients: ClientSocket[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.disconnect()
  }
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()))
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

const recordingLogger = (warnings: LogEntry[]): StructuredLogger => ({
  log: () => ok(undefined),
  debug: () => ok(undefined),
  info: () => ok(undefined),
  warn: (entry) => {
    warnings.push(entry)
    return ok(undefined)
  },
  error: () => ok(undefined),
  flush: () => ok(undefined),
  updateControls: () => undefined,
  snapshotMetrics: () => ({
    published: 0,
    droppedBySampling: 0,
    droppedByRateLimit: 0,
    droppedByQueue: 0
  })
})

const startHarness = async (origins: string[] = ['*:*']): Promise<Harness> => {
  const secret: string = TEST_SESSION_SECRET_VALID
  const config: Config = createDefaultConfig(secret)
  config.http.origins = origins
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  if (config.telnet !== undefined) {
    config.telnet.enabled = true
  }
  const { app, sessionMiddleware } = createAppAsync(config)
  const server = createServer(app)
  servers.push(server)

  const warnings: LogEntry[] = []
  // Pages are rendered with the loaded app config's session secret
  const { session } = await getConfig()
  const deps = { logger: recordingLogger(warnings), tokenSecret: session.secret }
  configureSocketIO(server, sessionMiddleware, { getCorsConfig: () => createCorsConfig(config) }, deps)
  configureTelnetNamespace(server, sessionMiddleware, config, deps)

  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`, warnings }
}

interface RawPage {
  readonly token: string
  readonly setCookie: string | undefined
}

const fetchPage = async (baseUrl: string, pagePath: string, cookie?: string): Promise<RawPage> => {
  const headers: Record<string, string> = cookie === undefined ? {} : { Cookie: cookie }
  if (pagePath === SESSION_PAGE) {
    headers['Authorization'] = BASIC_AUTH
  }
  const response = await fetch(`${baseUrl}${pagePath}`, { headers })
  const html = await response.text()
  const block = CONFIG_BLOCK.exec(html)?.[1]
  if (block === undefined) {
    throw new Error(`no config block in ${pagePath} (status ${response.status})`)
  }
  const parsed = JSON.parse(block) as { socket?: { token?: unknown } }
  const token = parsed.socket?.token
  if (typeof token !== 'string') {
    throw new TypeError('config block has no socket.token')
  }
  return { token, setCookie: response.headers.get('set-cookie')?.split(';')[0] ?? undefined }
}

/** Load a page that stores data in the session: its cookie and session token. */
const loadPage = async (baseUrl: string, pagePath = SESSION_PAGE, cookie?: string): Promise<PageSession> => {
  const page = await fetchPage(baseUrl, pagePath, cookie)
  const sessionCookie = page.setCookie ?? cookie
  if (sessionCookie === undefined) {
    throw new Error('no session cookie')
  }
  return { cookie: sessionCookie, token: page.token }
}

/** Load an anonymous page: no session cookie, a signed token stored nowhere. */
const loadAnonymousPage = async (baseUrl: string, pagePath = '/ssh/'): Promise<string> => {
  const page = await fetchPage(baseUrl, pagePath)
  expect(page.setCookie).toBeUndefined()
  return page.token
}

const handshake = (harness: Harness, options: HandshakeOptions = {}): Promise<HandshakeOutcome> =>
  new Promise((resolve) => {
    const client = ioClient(options.baseUrl ?? harness.baseUrl, {
      path: options.path ?? DEFAULTS.IO_PATH,
      transports: [options.transport ?? 'websocket'],
      extraHeaders: options.headers ?? {},
      reconnection: false,
      timeout: HANDSHAKE_TIMEOUT_MS,
      ...(options.token === undefined ? {} : { auth: { token: options.token } })
    })
    clients.push(client)
    client.on('connect', () => {
      resolve('connected')
    })
    client.on('connect_error', () => {
      resolve('refused')
    })
  })

const pollingHandshakeStatus = async (harness: Harness, headers: Record<string, string>): Promise<number> => {
  const response = await fetch(`${harness.baseUrl}${DEFAULTS.IO_PATH}/?EIO=4&transport=polling`, { headers })
  await response.arrayBuffer()
  return response.status
}

const stepOf = (entry: LogEntry): unknown => (entry.data as { step?: unknown } | undefined)?.step

/** Headers a browser sends on a WebSocket handshake from a page on `origin`. */
const browserHeaders = (origin: string, cookie?: string): Record<string, string> => ({
  Origin: origin,
  ...(cookie === undefined ? {} : { Cookie: cookie })
})

describe('Socket.IO handshake check', () => {
  describe('default http.origins (*:*)', () => {
    it('accepts the bundled client: same session cookie and its page token', async () => {
      const harness = await startHarness()
      const page = await loadPage(harness.baseUrl)
      for (const transport of ['websocket', 'polling'] as const) {
        expect(
          await handshake(harness, {
            transport,
            headers: browserHeaders(harness.baseUrl, page.cookie),
            token: page.token
          })
        ).toBe('connected')
      }
      expect(harness.warnings).toHaveLength(0)
    })

    it('refuses a page that rides the session cookie without the token, and logs it', async () => {
      const harness = await startHarness()
      const page = await loadPage(harness.baseUrl)
      for (const transport of ['websocket', 'polling'] as const) {
        expect(
          await handshake(harness, { transport, headers: browserHeaders(FOREIGN_ORIGIN, page.cookie) })
        ).toBe('refused')
      }

      expect(harness.warnings).toHaveLength(2)
      const [warning] = harness.warnings
      expect(warning).toMatchObject({
        event: 'socket_origin_rejected',
        context: { subsystem: 'security', reason: 'socket_origin_missing-token' }
      })
      expect(warning?.data).toEqual({
        path: `${DEFAULTS.IO_PATH}/`,
        origin: FOREIGN_ORIGIN,
        secFetchSite: null,
        step: 'missing-token'
      })
      const logged = JSON.stringify(harness.warnings)
      expect(logged).not.toContain(page.token)
      expect(logged).not.toContain(page.cookie)
    })

    it('refuses a wrong token and a token from another session', async () => {
      const harness = await startHarness()
      const victim = await loadPage(harness.baseUrl)
      const attacker = await loadPage(harness.baseUrl)
      expect(attacker.token).not.toBe(victim.token)
      expect(
        await handshake(harness, { headers: browserHeaders(FOREIGN_ORIGIN, victim.cookie), token: attacker.token })
      ).toBe('refused')
      expect(
        await handshake(harness, { headers: browserHeaders(harness.baseUrl, victim.cookie), token: 'wrong-token' })
      ).toBe('refused')
      expect(harness.warnings.map(stepOf)).toEqual(['token-mismatch', 'token-mismatch'])
    })

    it('keeps one token per session across page loads (several tabs)', async () => {
      const harness = await startHarness()
      const first = await loadPage(harness.baseUrl)
      const second = await loadPage(harness.baseUrl, '/ssh/', first.cookie)
      expect(second.token).toBe(first.token)
    })

    it('accepts an anonymous page (no session cookie) with its anonymous token', async () => {
      const harness = await startHarness()
      const token = await loadAnonymousPage(harness.baseUrl)
      for (const transport of ['websocket', 'polling'] as const) {
        expect(await handshake(harness, { transport, headers: browserHeaders(harness.baseUrl), token })).toBe(
          'connected'
        )
      }
      const telnetToken = await loadAnonymousPage(harness.baseUrl, '/telnet/')
      expect(
        await handshake(harness, {
          path: TELNET_DEFAULTS.IO_PATH,
          headers: browserHeaders(harness.baseUrl),
          token: telnetToken
        })
      ).toBe('connected')
    })

    it('refuses an anonymous token on a socket whose session holds data', async () => {
      const harness = await startHarness()
      const victim = await loadPage(harness.baseUrl)
      const minted = await loadAnonymousPage(harness.baseUrl)
      expect(
        await handshake(harness, { headers: browserHeaders(FOREIGN_ORIGIN, victim.cookie), token: minted })
      ).toBe('refused')
      expect(harness.warnings.map(stepOf)).toEqual(['token-mismatch'])
    })

    it('accepts a page token when the browser withheld the cookie (cross-site iframe)', async () => {
      const harness = await startHarness()
      const page = await loadPage(harness.baseUrl)
      expect(await handshake(harness, { headers: browserHeaders(harness.baseUrl), token: page.token })).toBe(
        'connected'
      )
    })

    it('refuses a cross-site page with no cookie and no token', async () => {
      const harness = await startHarness()
      expect(await handshake(harness, { headers: browserHeaders(FOREIGN_ORIGIN) })).toBe('refused')
      expect(harness.warnings.map(stepOf)).toEqual(['missing-token'])
    })

    it('accepts a non-browser client (no Origin, no Sec-Fetch-*) without a token', async () => {
      const harness = await startHarness()
      expect(await handshake(harness)).toBe('connected')
      expect(await handshake(harness, { transport: 'polling' })).toBe('connected')
    })

    it('refuses Origin null and no-Origin cross-site requests at the engine.io handshake', async () => {
      const harness = await startHarness()
      expect(await pollingHandshakeStatus(harness, { Origin: 'null' })).toBe(403)
      expect(await pollingHandshakeStatus(harness, { 'Sec-Fetch-Site': 'cross-site' })).toBe(403)
      expect(await handshake(harness, { headers: { Origin: 'null' } })).toBe('refused')
    })

    it('applies the same check to the telnet server', async () => {
      const harness = await startHarness()
      const session = await loadPage(harness.baseUrl)
      const page = await loadPage(harness.baseUrl, '/telnet/', session.cookie)
      const path = TELNET_DEFAULTS.IO_PATH
      expect(
        await handshake(harness, { path, headers: browserHeaders(harness.baseUrl, page.cookie), token: page.token })
      ).toBe('connected')
      for (const transport of ['websocket', 'polling'] as const) {
        expect(
          await handshake(harness, { path, transport, headers: browserHeaders(FOREIGN_ORIGIN, page.cookie) })
        ).toBe('refused')
      }
    })
  })

  describe('explicit http.origins allowlist', () => {
    it('accepts a listed Origin without a token, and needs the token otherwise', async () => {
      const harness = await startHarness([PORTAL_ORIGIN])
      const page = await loadPage(harness.baseUrl)
      expect(await handshake(harness, { headers: browserHeaders(PORTAL_ORIGIN) })).toBe('connected')
      expect(
        await handshake(harness, { path: TELNET_DEFAULTS.IO_PATH, headers: browserHeaders(PORTAL_ORIGIN) })
      ).toBe('connected')
      expect(await handshake(harness, { headers: browserHeaders(FOREIGN_ORIGIN, page.cookie) })).toBe('refused')
      expect(
        await handshake(harness, { headers: browserHeaders(harness.baseUrl, page.cookie), token: page.token })
      ).toBe('connected')
    })
  })

  describe('behind a proxy that rewrites Host without the port', () => {
    it('accepts the bundled client and refuses a same-host page on another port', async () => {
      const harness = await startHarness()
      const [, upstreamPort] = harness.baseUrl.split(/:(?=\d+$)/)
      const proxy = await startHostRewritingProxy({
        listenHost: TEST_NETWORK.LOOPBACK_IP,
        listenPort: 0,
        upstreamHost: TEST_NETWORK.LOOPBACK_IP,
        upstreamPort: Number(upstreamPort),
        forwardedHost: PROXY_FORWARDED_HOST
      })
      proxies.push(proxy)
      const proxyUrl = `http://${TEST_NETWORK.LOOPBACK_IP}:${proxy.port}`

      const page = await loadPage(proxyUrl)
      expect(
        await handshake(harness, {
          baseUrl: proxyUrl,
          headers: browserHeaders(proxyUrl, page.cookie),
          token: page.token
        })
      ).toBe('connected')
      // The origin the gateway would wrongly derive from the port-less Host
      expect(
        await handshake(harness, {
          baseUrl: proxyUrl,
          headers: browserHeaders(`http://${PROXY_FORWARDED_HOST}`, page.cookie)
        })
      ).toBe('refused')
    })
  })
})
