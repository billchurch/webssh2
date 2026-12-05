// tests/integration/credential-replay.vitest.ts
// Credential replay types only a password the client supplied for the
// current connection: never server-configured (user.*) or SSO-filled
// credentials, and never a password left over from an earlier login on the
// same socket.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { EventEmitter } from 'node:events'
import express from 'express'
import request from 'supertest'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { createBodyParserMiddleware } from '../../app/middleware/body-parser.middleware.js'
import { createSSOAuthMiddleware } from '../../app/middleware/sso.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { configureSocketIO } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Config } from '../../app/types/config.js'
import type { Services } from '../../app/services/interfaces.js'
import { createMockServices } from '../test-utils.js'
import {
  CONFIG_USERNAME,
  TEST_KEY_OPENSSH,
  TEST_NETWORK,
  TEST_OPERATOR_PASSWORD,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const HOST_PATH = `/ssh/host/${TEST_SSH.HOST}`
const NO_PASSWORD_ERROR = 'No stored password available'
const SERVER_CREDENTIALS_ERROR = 'Credential replay not available for server-provided credentials'

interface HarnessOptions {
  readonly allowReplay: boolean
  readonly configCredentials?: boolean
  readonly sso?: boolean
}

interface Harness {
  readonly services: Services
  readonly agent: ReturnType<typeof request.agent>
  readonly url: string
}

interface ShellStreamStub {
  readonly write: ReturnType<typeof vi.fn>
}

interface Permissions {
  readonly allowReplay?: boolean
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

const buildConfig = (options: HarnessOptions): Config => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.options.allowReplay = options.allowReplay
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  if (options.configCredentials === true) {
    config.ssh.host = TEST_SSH.HOST
    config.ssh.port = TEST_SSH.PORT
    config.user.name = CONFIG_USERNAME
    config.user.password = TEST_OPERATOR_PASSWORD
  }
  if (options.sso === true) {
    config.sso.enabled = true
  }
  return config
}

const startHarness = async (options: HarnessOptions): Promise<Harness> => {
  const config = buildConfig(options)
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)

  const app = express()
  app.use(sessionMiddleware)
  app.use(createBodyParserMiddleware())
  if (config.sso.enabled) {
    app.use(createSSOAuthMiddleware(config))
  }
  app.use('/ssh', createRoutesV2(config))

  const server = createServer(app)
  servers.push(server)
  const io = configureSocketIO(server, sessionMiddleware, {
    getCorsConfig: () => ({ origin: ['*'], methods: ['GET', 'POST'], credentials: true })
  })
  const services = createMockServices() as Services
  initSocket(io as Parameters<typeof initSocket>[0], config, services)

  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo

  return { services, agent: request.agent(server), url: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}` }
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

const connectSocket = (url: string, cookie?: string): ClientSocket => {
  const client = ioClient(url, {
    path: DEFAULTS.IO_PATH,
    transports: ['websocket'],
    ...(cookie === undefined ? {} : { extraHeaders: { Cookie: cookie } }),
    reconnection: false,
    forceNew: true
  })
  clients.push(client)
  return client
}

/** The permissions sent after a login (host key settings arrive separately) */
const nextLoginPermissions = (client: ClientSocket): Promise<Permissions> =>
  new Promise((resolve) => {
    const handler = (payload: Permissions): void => {
      if ('allowReplay' in payload) {
        client.off(SOCKET_EVENTS.PERMISSIONS, handler)
        resolve(payload)
      }
    }
    client.on(SOCKET_EVENTS.PERMISSIONS, handler)
  })

const waitForAuthRequest = (client: ClientSocket): Promise<void> =>
  new Promise((resolve) => {
    const handler = (payload: { action?: string }): void => {
      if (payload.action === 'request_auth') {
        client.off(SOCKET_EVENTS.AUTHENTICATION, handler)
        resolve()
      }
    }
    client.on(SOCKET_EVENTS.AUTHENTICATION, handler)
  })

/** Open a shell on the current connection and return its stream stub */
const openShell = async (client: ClientSocket, services: Services): Promise<ShellStreamStub> => {
  const shell = vi.mocked(services.ssh.shell)
  const calls = shell.mock.calls.length
  client.emit(SOCKET_EVENTS.TERMINAL, {})
  await vi.waitFor(() => {
    expect(shell.mock.calls).toHaveLength(calls + 1)
  })
  const result = await shell.mock.results.at(-1)?.value as { ok: true; value: ShellStreamStub }
  // The adapter records the shell after the shell promise resolves
  await new Promise((resolve) => setImmediate(resolve))
  return result.value
}

const requestReplay = async (client: ClientSocket): Promise<string | undefined> => {
  const error = new Promise<string>((resolve) => {
    client.once(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
      resolve(message)
    })
  })
  client.emit(SOCKET_EVENTS.CONTROL, 'replayCredentials')
  return Promise.race([
    error,
    new Promise<undefined>((resolve) => setTimeout(() => {
      resolve(undefined)
    }, 200))
  ])
}

const writtenText = (stream: ShellStreamStub): string =>
  stream.write.mock.calls.map((call) => String(call[0])).join('')

describe('credential replay', () => {
  it('types a password the visitor supplied with Basic Auth into the shell', async () => {
    const h = await startHarness({ allowReplay: true })
    const res = await h.agent.get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    const client = connectSocket(h.url, sessionCookie(res))
    const permissions = await nextLoginPermissions(client)
    expect(permissions.allowReplay).toBe(true)

    const stream = await openShell(client, h.services)
    expect(await requestReplay(client)).toBeUndefined()
    expect(stream.write).toHaveBeenCalledWith(Buffer.from(`${TEST_PASSWORD}\n`))
  })

  it('types a password the visitor sent on the socket into the shell', async () => {
    const h = await startHarness({ allowReplay: true })
    const client = connectSocket(h.url)
    await waitForAuthRequest(client)
    const permissions = nextLoginPermissions(client)
    client.emit(SOCKET_EVENTS.AUTH, {
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
    })
    expect((await permissions).allowReplay).toBe(true)

    const stream = await openShell(client, h.services)
    expect(await requestReplay(client)).toBeUndefined()
    expect(stream.write).toHaveBeenCalledWith(Buffer.from(`${TEST_PASSWORD}\n`))
  })

  it('refuses to replay server-configured credentials to an anonymous visitor', async () => {
    const h = await startHarness({ allowReplay: true, configCredentials: true })
    const res = await h.agent.get(HOST_PATH).expect(200)
    const client = connectSocket(h.url, sessionCookie(res))
    const permissions = await nextLoginPermissions(client)
    expect(permissions.allowReplay).toBe(false)
    expect(h.services.ssh.connect).toHaveBeenCalledWith(
      expect.objectContaining({ password: TEST_OPERATOR_PASSWORD })
    )

    const stream = await openShell(client, h.services)
    expect(await requestReplay(client)).toBe(SERVER_CREDENTIALS_ERROR)
    expect(writtenText(stream)).not.toContain(TEST_OPERATOR_PASSWORD)
  })

  it('refuses to replay a password the SSO middleware filled in from config', async () => {
    const h = await startHarness({ allowReplay: true, configCredentials: true, sso: true })
    const res = await h.agent.post(HOST_PATH).type('form').send({}).expect(200)
    const client = connectSocket(h.url, sessionCookie(res))
    const permissions = await nextLoginPermissions(client)
    expect(permissions.allowReplay).toBe(false)
    expect(h.services.ssh.connect).toHaveBeenCalledWith(
      expect.objectContaining({ password: TEST_OPERATOR_PASSWORD })
    )

    const stream = await openShell(client, h.services)
    expect(await requestReplay(client)).toBe(SERVER_CREDENTIALS_ERROR)
    expect(writtenText(stream)).not.toContain(TEST_OPERATOR_PASSWORD)
  })

  it('still replays a password the visitor posted with SSO enabled', async () => {
    const h = await startHarness({ allowReplay: true, configCredentials: true, sso: true })
    const res = await h.agent
      .post(HOST_PATH)
      .type('form')
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD })
      .expect(200)
    const client = connectSocket(h.url, sessionCookie(res))
    const permissions = await nextLoginPermissions(client)
    expect(permissions.allowReplay).toBe(true)

    const stream = await openShell(client, h.services)
    expect(await requestReplay(client)).toBeUndefined()
    expect(stream.write).toHaveBeenCalledWith(Buffer.from(`${TEST_PASSWORD}\n`))
  })

  it('does not replay the previous password after re-authenticating with a key', async () => {
    const h = await startHarness({ allowReplay: true })
    const connect = vi.mocked(h.services.ssh.connect)
    const first = await connect.getMockImplementation()?.(
      {} as Parameters<Services['ssh']['connect']>[0]
    )
    if (first?.ok !== true) {
      throw new Error('expected the mock connect to succeed')
    }
    connect
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ ok: true, value: { ...first.value, id: 'second-conn-id', client: new EventEmitter() } } as Awaited<ReturnType<Services['ssh']['connect']>>)

    const client = connectSocket(h.url)
    await waitForAuthRequest(client)
    const firstPermissions = nextLoginPermissions(client)
    client.emit(SOCKET_EVENTS.AUTH, {
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
    })
    expect((await firstPermissions).allowReplay).toBe(true)
    await openShell(client, h.services)

    const secondPermissions = nextLoginPermissions(client)
    client.emit(SOCKET_EVENTS.AUTH, {
      username: TEST_USERNAME,
      privateKey: TEST_KEY_OPENSSH,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
    })
    expect((await secondPermissions).allowReplay).toBe(false)
    const stream = await openShell(client, h.services)
    stream.write.mockClear()

    expect(await requestReplay(client)).toBe(NO_PASSWORD_ERROR)
    expect(writtenText(stream)).not.toContain(TEST_PASSWORD)
  })

  it('is off by default', () => {
    const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
    expect(config.options.allowReplay).toBe(false)
  })
})
