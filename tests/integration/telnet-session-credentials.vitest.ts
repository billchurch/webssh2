// tests/integration/telnet-session-credentials.vitest.ts
// Basic Auth credentials an SSH route stored in the HTTP session never reach
// a telnet login. With telnet enabled, a session that holds them gets a
// telnet page without the stored target or autoConnect, and the telnet
// socket asks for credentials instead of connecting, whether or not the SSH
// rules allow the stored target. The SSH socket's auto-connect is unchanged.
// Runs through the real session middleware, store and both Socket.IO servers.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import request from 'supertest'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { createTelnetRoutes } from '../../app/routes/telnet-routes.js'
import { configureSocketIO, configureTelnetNamespace } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { DEFAULTS, TELNET_DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Services } from '../../app/services/interfaces.js'
import type { Config } from '../../app/types/config.js'
import { createMockServices } from '../test-utils.js'
import {
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_NETWORK,
  TEST_SUBNETS,
  TEST_USERNAME
} from '../test-constants.js'

const LISTED_HOST = 'telnet.internal.example'
const OUTSIDE_HOST = 'outside.example'
const TELNET_PORT = 23
const TYPED_USERNAME = `${TEST_USERNAME}-typed`

interface Harness {
  readonly services: Services
  readonly agent: ReturnType<typeof request.agent>
  readonly url: string
}

interface AuthEvent {
  readonly action?: string
  readonly success?: boolean
}

const servers: HttpServer[] = []
const clients: ClientSocket[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.disconnect()
  }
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

const makeTelnetService = (): NonNullable<Services['telnet']> => ({
  connect: vi.fn(() => Promise.resolve({ ok: true, value: { id: 'telnet-conn' } })),
  shell: vi.fn(() => Promise.resolve({ ok: false, error: new Error('no shell in test') })),
  resize: vi.fn(() => ({ ok: true, value: undefined })),
  disconnect: vi.fn(() => Promise.resolve({ ok: true, value: undefined })),
  getConnectionStatus: vi.fn(() => ({ ok: true, value: null }))
}) as unknown as NonNullable<Services['telnet']>

const startHarness = async (configure: (config: Config) => void): Promise<Harness> => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  if (config.telnet === undefined) {
    throw new Error('expected a telnet config block')
  }
  config.telnet.enabled = true
  configure(config)
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)

  const app = express()
  app.use(sessionMiddleware)
  app.use('/ssh', createRoutesV2(config))
  app.use('/telnet', createTelnetRoutes(config))

  const server = createServer(app)
  servers.push(server)
  const services = createMockServices() as Services
  services.telnet = makeTelnetService()

  const sshIo = configureSocketIO(server, sessionMiddleware, {
    getCorsConfig: () => ({ origin: ['*'], methods: ['GET', 'POST'], credentials: true })
  })
  initSocket(sshIo as Parameters<typeof initSocket>[0], config, services)
  const telnetIo = configureTelnetNamespace(server, sessionMiddleware, config)
  if (telnetIo === null) {
    throw new Error('expected the telnet namespace')
  }
  initSocket(telnetIo as Parameters<typeof initSocket>[0], config, services, 'telnet')

  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return {
    services,
    agent: request.agent(server),
    url: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`
  }
}

/** ssh.basicAuthAllowedHosts lists the target: Basic Auth is allowed there for SSH */
const allowedTargetConfig = (config: Config): void => {
  config.ssh.basicAuthAllowedHosts = [`${LISTED_HOST}:${TELNET_PORT}`]
}

/** Only ssh.allowedSubnets is set; OUTSIDE_HOST is not in it */
const subnetOnlyConfig = (config: Config): void => {
  config.ssh.allowedSubnets = [TEST_SUBNETS.PRIVATE_10]
}

const sessionCookie = (res: request.Response): string => {
  const header = res.headers['set-cookie'] as string[] | string | undefined
  const cookies = header === undefined ? [] : [header].flat()
  const cookie = cookies.find((c) => c.startsWith(`${DEFAULTS.SESSION_COOKIE_NAME}=`))
  if (cookie === undefined) {
    throw new Error('expected a session cookie')
  }
  return cookie.split(';')[0] ?? ''
}

const connectSocket = (url: string, cookie: string, path: string): ClientSocket => {
  const client = ioClient(url, {
    path,
    transports: ['websocket'],
    extraHeaders: { Cookie: cookie },
    reconnection: false,
    forceNew: true
  })
  clients.push(client)
  return client
}

/** Collect authentication events until the server asks for credentials */
const untilAuthRequest = (client: ClientSocket): Promise<AuthEvent[]> =>
  new Promise((resolve) => {
    const seen: AuthEvent[] = []
    const handler = (payload: AuthEvent): void => {
      seen.push(payload)
      if (payload.action === 'request_auth') {
        client.off(SOCKET_EVENTS.AUTHENTICATION, handler)
        resolve(seen)
      }
    }
    client.on(SOCKET_EVENTS.AUTHENTICATION, handler)
  })

const injectedConfig = (html: string): Record<string, unknown> => {
  const match = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (match?.[1] === undefined) {
    throw new Error('expected an injected config block')
  }
  return JSON.parse(match[1]) as Record<string, unknown>
}

/** Store Basic Auth credentials in the session for host:23, as the SSH route does */
const storeBasicAuth = async (h: Harness, host: string): Promise<string> => {
  const res = await h.agent
    .get(`/ssh/host/${host}?port=${TELNET_PORT}`)
    .auth(TEST_USERNAME, TEST_PASSWORD)
    .expect(200)
  return sessionCookie(res)
}

const expectTelnetPromptsWithoutLogin = async (h: Harness, cookie: string, host: string): Promise<void> => {
  // The telnet page carries neither the stored target nor autoConnect
  const page = await h.agent.get('/telnet/').set('Cookie', cookie).expect(200)
  const config = injectedConfig(page.text)
  expect(config['autoConnect']).toBe(false)
  expect(config['ssh']).toBeUndefined()
  expect(page.text).not.toContain(host)
  expect(page.text).not.toContain(TEST_PASSWORD)

  // The telnet socket asks for credentials; nothing is sent anywhere
  const client = connectSocket(h.url, cookie, TELNET_DEFAULTS.IO_PATH)
  const events = await untilAuthRequest(client)
  expect(events.some((e) => e.action === 'auth_result' && e.success === true)).toBe(false)
  expect(h.services.telnet?.connect).not.toHaveBeenCalled()
  expect(h.services.auth.authenticate).not.toHaveBeenCalled()

  // A login the user types still connects, with what they typed
  client.emit(SOCKET_EVENTS.AUTH, {
    username: TYPED_USERNAME,
    password: TEST_PASSWORD,
    host,
    port: TELNET_PORT
  })
  await vi.waitFor(() => {
    expect(h.services.telnet?.connect).toHaveBeenCalledWith(
      expect.objectContaining({ host, port: TELNET_PORT, username: TYPED_USERNAME })
    )
  })
  expect(h.services.telnet?.connect).toHaveBeenCalledTimes(1)
}

describe('telnet namespace with a Basic Auth session', () => {
  it('does not log in to a target the SSH Basic Auth rules allow', async () => {
    const h = await startHarness(allowedTargetConfig)
    const cookie = await storeBasicAuth(h, LISTED_HOST)

    await expectTelnetPromptsWithoutLogin(h, cookie, LISTED_HOST)
  })

  it('does not log in to a target outside ssh.allowedSubnets', async () => {
    const h = await startHarness(subnetOnlyConfig)
    const cookie = await storeBasicAuth(h, OUTSIDE_HOST)

    await expectTelnetPromptsWithoutLogin(h, cookie, OUTSIDE_HOST)
  })

  it('leaves the SSH socket auto-connect for an allowed target unchanged', async () => {
    const h = await startHarness(allowedTargetConfig)
    const cookie = await storeBasicAuth(h, LISTED_HOST)

    connectSocket(h.url, cookie, DEFAULTS.IO_PATH)
    await vi.waitFor(() => {
      expect(h.services.ssh.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: LISTED_HOST, port: TELNET_PORT, username: TEST_USERNAME })
      )
    })
    expect(h.services.telnet?.connect).not.toHaveBeenCalled()
  })
})
