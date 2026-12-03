// tests/integration/socket-session-persistence.vitest.ts
// Session writes made by the socket handlers reach the session store (#660):
// an SSH auth failure stops the next Basic Auth request from repopulating the
// credentials, a later success clears authFailed, and a socket-side save
// never restores what /clear-credentials removed meanwhile.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express, { type Request } from 'express'
import request from 'supertest'
import type { SessionData } from 'express-session'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { configureSocketIO } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Services } from '../../app/services/interfaces.js'
import type { AuthSession } from '../../app/auth/auth-utils.js'
import { createMockServices } from '../test-utils.js'
import {
  TEST_PASSWORD,
  TEST_PASSWORD_ALT,
  TEST_SESSION_SECRET_VALID,
  TEST_NETWORK,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const AUTH_ERROR = 'All configured authentication methods failed'
const HOST_PATH = `/ssh/host/${TEST_SSH.HOST}`

type ConnectResult = Awaited<ReturnType<Services['ssh']['connect']>>

const connectFailure = (): ConnectResult => ({ ok: false, error: new Error(AUTH_ERROR) })

interface Harness {
  readonly store: EphemeralSessionStore
  readonly services: Services
  readonly agent: ReturnType<typeof request.agent>
  readonly url: string
  readonly server: HttpServer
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

const startHarness = async (): Promise<Harness> => {
  const secret: string = TEST_SESSION_SECRET_VALID
  const config = createDefaultConfig(secret)
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)

  const app = express()
  app.use(sessionMiddleware)
  // Stands in for a POST login: credentials stored alongside authFailed
  app.get('/test/seed', (req, res) => {
    const { session } = req as Request & { session: AuthSession }
    session.sshCredentials = {
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    }
    session.authMethod = 'POST'
    session.authFailed = true
    res.sendStatus(204)
  })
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

  return { store, services, agent: request.agent(server), url: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`, server }
}

const storedSession = (store: EphemeralSessionStore): Promise<SessionData & AuthSession> =>
  new Promise((resolve, reject) => {
    store.all((error, sessions) => {
      const list = Array.isArray(sessions) ? sessions : []
      if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('unexpected error'))
        return
      }
      if (list.length !== 1) {
        reject(new Error(`expected one stored session, found ${list.length}`))
        return
      }
      resolve(list[0] as SessionData & AuthSession)
    })
  })

const sessionCookie = (res: request.Response): string => {
  const header = res.headers['set-cookie'] as string[] | string | undefined
  const cookies = header === undefined ? [] : [header].flat()
  const cookie = cookies.find((c) => c.startsWith(`${DEFAULTS.SESSION_COOKIE_NAME}=`))
  if (cookie === undefined) {
    throw new Error('expected a session cookie')
  }
  return cookie.split(';')[0] ?? ''
}

const connectSocket = (url: string, cookie: string): ClientSocket => {
  const client = ioClient(url, {
    path: DEFAULTS.IO_PATH,
    transports: ['websocket'],
    extraHeaders: { Cookie: cookie },
    reconnection: false,
    forceNew: true
  })
  clients.push(client)
  return client
}

interface AuthEvent {
  action?: string
  success?: boolean
}

const nextAuthEvent = (client: ClientSocket, action: string): Promise<AuthEvent> =>
  new Promise((resolve) => {
    const handler = (payload: AuthEvent): void => {
      if (payload.action === action) {
        client.off(SOCKET_EVENTS.AUTHENTICATION, handler)
        resolve(payload)
      }
    }
    client.on(SOCKET_EVENTS.AUTHENTICATION, handler)
  })

const manualCredentials = {
  username: TEST_USERNAME,
  password: TEST_PASSWORD_ALT,
  host: TEST_SSH.HOST,
  port: TEST_SSH.PORT
}

describe('socket-side session writes reach the store', () => {
  it('an SSH auth failure stops the next Basic Auth request from repopulating credentials', async () => {
    const h = await startHarness()
    vi.mocked(h.services.ssh.connect).mockResolvedValue(connectFailure())

    const first = await h.agent.get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store)).sshCredentials).toBeDefined()

    const client = connectSocket(h.url, sessionCookie(first))
    // Auto-connects with the stored Basic credentials, which fail
    await vi.waitFor(async () => {
      expect((await storedSession(h.store)).authFailed).toBe(true)
    })
    expect(h.services.ssh.connect).toHaveBeenCalledTimes(1)
    const afterFailure = await storedSession(h.store)
    expect(afterFailure.sshCredentials).toBeUndefined()
    expect(afterFailure.usedBasicAuth).toBe(false)
    client.disconnect()

    // A reload sends the cached Basic header again: it must not log in again
    await h.agent.get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD).expect(401)
    const afterReload = await storedSession(h.store)
    expect(afterReload.sshCredentials).toBeUndefined()
    expect(afterReload.authFailed).toBeUndefined()
  })

  it('a later successful login on the socket clears authFailed in the store', async () => {
    const h = await startHarness()
    vi.mocked(h.services.ssh.connect).mockResolvedValueOnce(connectFailure())

    const first = await h.agent.get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    const client = connectSocket(h.url, sessionCookie(first))
    await vi.waitFor(async () => {
      expect((await storedSession(h.store)).authFailed).toBe(true)
    })

    const result = nextAuthEvent(client, 'auth_result')
    client.emit(SOCKET_EVENTS.AUTH, manualCredentials)
    expect((await result).success).toBe(true)

    await vi.waitFor(async () => {
      expect('authFailed' in (await storedSession(h.store))).toBe(false)
    })
    expect((await storedSession(h.store)).sshCredentials).toBeUndefined()
  })

  it('a socket-side save does not undo /clear-credentials made while the socket was open', async () => {
    const h = await startHarness()
    const setSpy = vi.spyOn(h.store, 'set')

    const seeded = await h.agent.get('/test/seed').expect(204)
    const client = connectSocket(h.url, sessionCookie(seeded))
    // authFailed stops the auto-connect, so the socket asks for credentials
    await nextAuthEvent(client, 'request_auth')
    expect(h.services.ssh.connect).not.toHaveBeenCalled()

    await h.agent.get('/ssh/clear-credentials').expect(200)
    const cleared = await storedSession(h.store)
    expect(cleared.sshCredentials).toBeUndefined()
    expect(cleared.authMethod).toBeUndefined()
    const setsBeforeLogin = setSpy.mock.calls.length

    // The socket's copy still holds the seeded credentials and authFailed;
    // the success write must save on top of the store's copy, not its own.
    const result = nextAuthEvent(client, 'auth_result')
    client.emit(SOCKET_EVENTS.AUTH, manualCredentials)
    expect((await result).success).toBe(true)
    await vi.waitFor(() => {
      expect(setSpy.mock.calls.length).toBeGreaterThan(setsBeforeLogin)
    })

    const afterLogin = await storedSession(h.store)
    expect(afterLogin.sshCredentials).toBeUndefined()
    expect(afterLogin.authMethod).toBeUndefined()
    expect('authFailed' in afterLogin).toBe(false)
  })

  it('a failing store save is not sent to the client and the socket stays usable', async () => {
    const h = await startHarness()
    vi.mocked(h.services.ssh.connect).mockResolvedValueOnce(connectFailure())

    const first = await h.agent.get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    const setSpy = vi.spyOn(h.store, 'set').mockImplementation((_sid, _data, callback) => {
      callback?.(new Error('store unavailable'))
    })

    const client = connectSocket(h.url, sessionCookie(first))
    const errors: unknown[] = []
    client.on(SOCKET_EVENTS.SSH_ERROR, (payload: unknown) => {
      errors.push(payload)
    })
    const connectionError = new Promise<{ errorType?: string }>((resolve) => {
      client.once(SOCKET_EVENTS.CONNECTION_ERROR, resolve)
    })
    expect((await connectionError).errorType).toBe('auth')
    await vi.waitFor(() => {
      expect(setSpy).toHaveBeenCalled()
    })

    // The store kept its copy; the socket still works and can log in
    expect((await storedSession(h.store)).sshCredentials).toBeDefined()
    const result = nextAuthEvent(client, 'auth_result')
    client.emit(SOCKET_EVENTS.AUTH, manualCredentials)
    expect((await result).success).toBe(true)
    expect(client.connected).toBe(true)
    expect(errors).toEqual([])
  })
})
