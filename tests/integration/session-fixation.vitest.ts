// tests/integration/session-fixation.vitest.ts
// A session id issued before login never carries the login: every HTTP route
// that stores credentials gives the session a new id and a new socket token,
// the socket login stores no credentials, and a request with two session
// cookies (one planted by another page of the site) uses neither.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import request from 'supertest'
import type { SessionData } from 'express-session'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { createBodyParserMiddleware } from '../../app/middleware/body-parser.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { configureSocketIO } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Services } from '../../app/services/interfaces.js'
import type { AuthSession } from '../../app/auth/auth-utils.js'
import type { Config } from '../../app/types/config.js'
import { createMockServices } from '../test-utils.js'
import {
  TEST_IPS,
  TEST_NETWORK,
  TEST_OPERATOR_PASSWORD,
  TEST_PASSWORD,
  TEST_PASSWORD_ALT,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const COOKIE_NAME = DEFAULTS.SESSION_COOKIE_NAME
const CONFIG_BLOCK = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/
// A query option is stored in the session: an anonymous visitor gets a
// stored session and its cookie, which another page could plant
const ANONYMOUS_PAGE = '/ssh/?header=planted'
const HOST_PATH = `/ssh/host/${TEST_SSH.HOST}`
const FOREIGN_ORIGIN = 'https://evil.example'
const SOCKET_TIMEOUT_MS = 3000

interface Harness {
  readonly store: EphemeralSessionStore
  readonly services: Services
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

const startHarness = async (mutate?: (config: Config) => void): Promise<Harness> => {
  const secret: string = TEST_SESSION_SECRET_VALID
  const config = createDefaultConfig(secret)
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  config.csp.mode = 'off'
  mutate?.(config)
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)

  const app = express()
  app.use(sessionMiddleware)
  app.use(createBodyParserMiddleware())
  app.use('/ssh', createRoutesV2(config))

  const server = createServer(app)
  servers.push(server)
  const io = configureSocketIO(
    server,
    sessionMiddleware,
    { getCorsConfig: () => ({ origin: ['*:*'], methods: ['GET', 'POST'], credentials: true }) },
    { tokenSecret: secret }
  )
  const services = createMockServices() as Services
  initSocket(io as Parameters<typeof initSocket>[0], config, services)

  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return { store, services, url: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`, server }
}

const sessionCookie = (res: request.Response): string | undefined => {
  const header = res.headers['set-cookie'] as string[] | string | undefined
  const cookies = header === undefined ? [] : [header].flat()
  // An expiring copy (Max-Age 0 / past Expires) is not the session's cookie
  const cookie = cookies.find(
    (c) => c.startsWith(`${COOKIE_NAME}=`) && !c.startsWith(`${COOKIE_NAME}=;`)
  )
  return cookie?.split(';')[0]
}

const requireCookie = (res: request.Response): string => {
  const cookie = sessionCookie(res)
  if (cookie === undefined) {
    throw new Error(`expected a session cookie (status ${res.status})`)
  }
  return cookie
}

interface PageConfig {
  autoConnect?: boolean
  ssh?: { host?: string }
  socket?: { token?: string }
}

const pageConfig = (res: request.Response): PageConfig => {
  const block = CONFIG_BLOCK.exec(res.text)?.[1]
  if (block === undefined) {
    throw new Error(`no config block (status ${res.status})`)
  }
  return JSON.parse(block) as PageConfig
}

const pageToken = (res: request.Response): string => {
  const token = pageConfig(res).socket?.token
  if (typeof token !== 'string') {
    throw new TypeError('no socket token in the page')
  }
  return token
}

/** An anonymous visitor's stored session: what an attacker would plant. */

const allSessions = (store: EphemeralSessionStore): Promise<Array<SessionData & AuthSession>> =>
  new Promise((resolve, reject) => {
    store.all((error, sessions) => {
      if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('store error'))
        return
      }
      resolve((Array.isArray(sessions) ? sessions : []) as Array<SessionData & AuthSession>)
    })
  })

/**
 * A stored session that holds no credentials, as an attacker could plant:
 * the store keeps no session for page options alone, so the attacker logs
 * in with its own account and clears the credentials again.
 */
const plantableCookie = async (h: Harness): Promise<string> => {
  const login = await request(h.server)
    .post(`/ssh/host/${TEST_IPS.PRIVATE_172}`)
    .type('form')
    .send({ username: TEST_USERNAME, password: TEST_PASSWORD_ALT })
    .expect(200)
  const cookie = requireCookie(login)
  await request(h.server).get('/ssh/clear-credentials').set('Cookie', cookie).expect(200)
  const sessions = await allSessions(h.store)
  expect(sessions.some((stored) => stored.sshCredentials === undefined)).toBe(true)
  return cookie
}

const openSocket = (
  url: string,
  headers: Record<string, string>,
  token?: string
): ClientSocket => {
  const client = ioClient(url, {
    path: DEFAULTS.IO_PATH,
    transports: ['websocket'],
    extraHeaders: headers,
    reconnection: false,
    forceNew: true,
    timeout: SOCKET_TIMEOUT_MS,
    ...(token === undefined ? {} : { auth: { token } })
  })
  clients.push(client)
  return client
}

interface AuthEvent {
  action?: string
  success?: boolean
}

/** The first authentication event: `request_auth` or an auto-connect `auth_result`. */
const firstAuthEvent = (client: ClientSocket): Promise<AuthEvent> =>
  new Promise((resolve) => {
    client.once(SOCKET_EVENTS.AUTHENTICATION, (payload: AuthEvent) => {
      resolve(payload)
    })
  })

const handshakeOutcome = (client: ClientSocket): Promise<'connected' | 'refused'> =>
  new Promise((resolve) => {
    client.on('connect', () => {
      resolve('connected')
    })
    client.on('connect_error', () => {
      resolve('refused')
    })
  })

const postLogin = (h: Harness, cookie: string): request.Test =>
  request(h.server)
    .post(HOST_PATH)
    .set('Cookie', cookie)
    .type('form')
    .send({ username: TEST_USERNAME, password: TEST_PASSWORD })

describe('session id renewal at login', () => {
  it('a POST login gives the session a new id; the planted id does not auto-connect', async () => {
    const h = await startHarness()
    const planted = await plantableCookie(h)

    const login = await postLogin(h, planted).expect(200)
    const renewed = requireCookie(login)
    expect(renewed).not.toBe(planted)
    expect(pageConfig(login).autoConnect).toBe(true)

    // The attacker reuses the id it planted: nothing to connect with
    const attacker = openSocket(h.url, { Cookie: planted })
    expect((await firstAuthEvent(attacker)).action).toBe('request_auth')
    expect(h.services.ssh.connect).not.toHaveBeenCalled()

    // The victim's own (renewed) session still logs in on its own
    const victim = openSocket(h.url, { Cookie: renewed })
    expect(await firstAuthEvent(victim)).toMatchObject({ action: 'auth_result', success: true })
    expect(h.services.ssh.connect).toHaveBeenCalledTimes(1)

    // The planted session is gone from the store; only the renewed one is left
    const sessions = await allSessions(h.store)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.sshCredentials?.username).toBe(TEST_USERNAME)
  })

  it('a Basic Auth login gives the session a new id; the planted id does not auto-connect', async () => {
    const h = await startHarness()
    const planted = await plantableCookie(h)

    const login = await request(h.server)
      .get(HOST_PATH)
      .set('Cookie', planted)
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)
    const renewed = requireCookie(login)
    expect(renewed).not.toBe(planted)

    const attacker = openSocket(h.url, { Cookie: planted })
    expect((await firstAuthEvent(attacker)).action).toBe('request_auth')
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })

  it('the server-configured credentials route gives the session a new id', async () => {
    const h = await startHarness((config) => {
      config.user.name = TEST_USERNAME
      config.user.password = TEST_OPERATOR_PASSWORD
      config.ssh.host = TEST_SSH.HOST
    })
    const planted = await plantableCookie(h)

    const page = await request(h.server).get('/ssh/host/').set('Cookie', planted).expect(200)

    const renewed = requireCookie(page)
    expect(renewed).not.toBe(planted)
    const attacker = openSocket(h.url, { Cookie: planted })
    expect((await firstAuthEvent(attacker)).action).toBe('request_auth')
  })

  it('keeps the id while the browser resends the same Basic Auth, and renews it when it changes', async () => {
    const h = await startHarness()
    const first = await request(h.server).get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    const cookie = requireCookie(first)

    // Every page load resends cached Basic Auth: open tabs keep their session
    const again = await request(h.server)
      .get(HOST_PATH)
      .set('Cookie', cookie)
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)
    expect(sessionCookie(again) ?? cookie).toBe(cookie)
    expect(pageToken(again)).toBe(pageToken(first))

    // Other credentials replace the login: new id
    const other = await request(h.server)
      .get(HOST_PATH)
      .set('Cookie', cookie)
      .auth(TEST_USERNAME, TEST_PASSWORD_ALT)
      .expect(200)
    expect(requireCookie(other)).not.toBe(cookie)
  })

  it('renews the socket token: a token issued before login stops working', async () => {
    const h = await startHarness()
    const planted = await plantableCookie(h)
    const before = await request(h.server).get(ANONYMOUS_PAGE).set('Cookie', planted).expect(200)
    const oldToken = pageToken(before)

    const login = await postLogin(h, planted).expect(200)
    const renewed = requireCookie(login)
    const newToken = pageToken(login)
    expect(newToken).not.toBe(oldToken)

    // A browser handshake (Origin present) on the renewed session needs its token
    const withOld = openSocket(h.url, { Origin: FOREIGN_ORIGIN, Cookie: renewed }, oldToken)
    expect(await handshakeOutcome(withOld)).toBe('refused')
    const withNew = openSocket(h.url, { Origin: FOREIGN_ORIGIN, Cookie: renewed }, newToken)
    expect(await handshakeOutcome(withNew)).toBe('connected')
  })
})

describe('socket login and a planted session id', () => {
  it('a login over the socket stores no credentials, so the planted id stays empty', async () => {
    const h = await startHarness()
    const planted = await plantableCookie(h)

    // The victim's page uses the planted id and logs in through the form
    const victim = openSocket(h.url, { Cookie: planted })
    expect((await firstAuthEvent(victim)).action).toBe('request_auth')
    const result = new Promise<AuthEvent>((resolve) => {
      victim.on(SOCKET_EVENTS.AUTHENTICATION, (payload: AuthEvent) => {
        if (payload.action === 'auth_result') {
          resolve(payload)
        }
      })
    })
    victim.emit(SOCKET_EVENTS.AUTH, {
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
    })
    expect((await result).success).toBe(true)
    expect(h.services.ssh.connect).toHaveBeenCalledTimes(1)

    // Whatever the socket persisted, no credential reached the store
    await vi.waitFor(async () => {
      const sessions = await allSessions(h.store)
      expect(sessions).toHaveLength(1)
      expect(sessions[0]?.sshCredentials).toBeUndefined()
    })

    // The attacker's socket on the same id has nothing to log in with
    const attacker = openSocket(h.url, { Cookie: planted })
    expect((await firstAuthEvent(attacker)).action).toBe('request_auth')
    expect(h.services.ssh.connect).toHaveBeenCalledTimes(1)
  })
})

describe('a second, planted session cookie', () => {
  it('is never used: a request carrying two session cookies gets neither session', async () => {
    const h = await startHarness()
    // The attacker logs in to its own host with its own account
    const attackerLogin = await request(h.server)
      .post(`/ssh/host/${TEST_IPS.PRIVATE_10}`)
      .type('form')
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD_ALT })
      .expect(200)
    const attackerCookie = requireCookie(attackerLogin)
    const victimCookie = await plantableCookie(h)

    // A cookie with a longer Path is sent first, so it would win
    const both = `${attackerCookie}; ${victimCookie}`
    const page = await request(h.server).get('/ssh/').set('Cookie', both).expect(200)
    const config = pageConfig(page)
    expect(config.autoConnect).not.toBe(true)
    expect(config.ssh?.host).not.toBe(TEST_IPS.PRIVATE_10)

    // The response asks the browser to drop copies with a longer Path
    const header = page.headers['set-cookie'] as string[] | string | undefined
    const expiring = (header === undefined ? [] : [header].flat()).filter((c) =>
      c.startsWith(`${COOKIE_NAME}=;`)
    )
    expect(expiring.some((c) => /Path=\/ssh(;|$)/.test(c))).toBe(true)

    const socket = openSocket(h.url, { Cookie: both })
    expect((await firstAuthEvent(socket)).action).toBe('request_auth')
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })
})
