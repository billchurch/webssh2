// tests/integration/cross-site-session-writes.vitest.ts
// A browser resends cached Basic Auth on any navigation, a link on another
// site included. A cross-site GET /ssh/host/:host or GET /ssh/ gets its page
// but leaves the session's auth state as it was (#721): it does not clear
// the stored login, a recorded login failure or the env vars. Same-origin
// pages, typed URLs and clients without Fetch Metadata keep the earlier
// behaviour. Runs through the real session middleware and store.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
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
import type { Config } from '../../app/types/config.js'
import { createMockServices } from '../test-utils.js'
import {
  TEST_PASSWORD,
  TEST_PASSWORD_ALT,
  TEST_SESSION_SECRET_VALID,
  TEST_NETWORK,
  TEST_SSH,
  TEST_SSH_OTHER_HOST,
  TEST_USERNAME
} from '../test-constants.js'

const OTHER_HOST = TEST_SSH_OTHER_HOST
const ALLOWED_PATH = `/ssh/host/${TEST_SSH.HOST}`
const OTHER_PATH = `/ssh/host/${OTHER_HOST}`
const SEC_FETCH_SITE = 'Sec-Fetch-Site'
const SEEDED_ENV = 'LANG:C'
const AUTH_ERROR = 'All configured authentication methods failed'

interface Harness {
  readonly store: EphemeralSessionStore
  readonly services: Services
  readonly agent: ReturnType<typeof request.agent>
  readonly url: string
}

type StoredSession = SessionData & AuthSession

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

const startHarness = async (
  configure: (config: Config) => void = () => undefined
): Promise<Harness> => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  configure(config)
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)

  const app = express()
  app.use(express.json())
  app.use(sessionMiddleware)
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
  return {
    store,
    services,
    agent: request.agent(server),
    url: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`
  }
}

const storedSession = (store: EphemeralSessionStore): Promise<StoredSession | undefined> =>
  new Promise((resolve, reject) => {
    store.all((error, sessions) => {
      if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('unexpected error'))
        return
      }
      const list = Array.isArray(sessions) ? sessions : []
      resolve(list[0] as StoredSession | undefined)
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

const connectSocket = (
  url: string,
  cookie: string,
  auth?: Record<string, unknown>
): ClientSocket => {
  const client = ioClient(url, {
    path: DEFAULTS.IO_PATH,
    transports: ['websocket'],
    extraHeaders: { Cookie: cookie },
    reconnection: false,
    forceNew: true,
    ...(auth === undefined ? {} : { auth })
  })
  clients.push(client)
  return client
}

const nextAuthRequest = (client: ClientSocket): Promise<void> =>
  new Promise((resolve) => {
    const handler = (payload: { action?: string }): void => {
      if (payload.action === 'request_auth') {
        client.off(SOCKET_EVENTS.AUTHENTICATION, handler)
        resolve()
      }
    }
    client.on(SOCKET_EVENTS.AUTHENTICATION, handler)
  })

/** The JSON config the server injected into the page */
const injectedConfig = (html: string): Record<string, unknown> => {
  const match = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (match?.[1] === undefined) {
    throw new Error('expected an injected config block')
  }
  return JSON.parse(match[1]) as Record<string, unknown>
}

/** A same-origin Basic Auth page load of the allowed host: the stored login */
const logIn = (h: Harness, query: Record<string, string> = {}): Promise<request.Response> =>
  h.agent
    .get(ALLOWED_PATH)
    .query(query)
    .set(SEC_FETCH_SITE, 'same-origin')
    .auth(TEST_USERNAME, TEST_PASSWORD)
    .expect(200)

/** A Basic Auth page load of the other host, as the browser marks it */
const loadOtherHost = (h: Harness, site: string): request.Test =>
  h.agent.get(OTHER_PATH).set(SEC_FETCH_SITE, site).auth(TEST_USERNAME, TEST_PASSWORD)

describe('a cross-site link to a target that is not allowed (#721)', () => {
  it('serves the login form and keeps the stored login for its own target', async () => {
    const h = await startHarness()
    await logIn(h)
    const setSpy = vi.spyOn(h.store, 'set')

    const res = await loadOtherHost(h, 'cross-site').expect(200)

    // The session is not written, and still holds the login for its target
    expect(setSpy).not.toHaveBeenCalled()
    const stored = await storedSession(h.store)
    expect(stored?.usedBasicAuth).toBe(true)
    expect(stored?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST, username: TEST_USERNAME })

    // The page is the login form for the other host, without the stored
    // login's target, and its socket declines the stored login
    expect(res.text).not.toContain(TEST_PASSWORD)
    const config = injectedConfig(res.text)
    expect(config).toMatchObject({
      autoConnect: false,
      connectionMode: 'host-locked',
      lockedHost: OTHER_HOST,
      socket: { storedLogin: false }
    })
    expect(config['ssh']).toEqual({ sshterm: 'xterm-256color' })
  })

  it('does not take the login form header text from the link', async () => {
    const h = await startHarness()
    await logIn(h)

    const res = await h.agent
      .get(OTHER_PATH)
      .query({ header: 'Session expired', headerBackground: 'red' })
      .set(SEC_FETCH_SITE, 'cross-site')
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)

    expect(injectedConfig(res.text)['header']).toBeUndefined()
  })

  it('never uses the withheld credentials: the page socket asks for a login', async () => {
    const h = await startHarness()
    // The cross-site response writes no session, so it sets no cookie
    const cookie = sessionCookie(await logIn(h))
    await loadOtherHost(h, 'cross-site').expect(200)

    const client = connectSocket(h.url, cookie, { storedLogin: false })
    await nextAuthRequest(client)
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })

  it('leaves the stored login usable for its own target', async () => {
    const h = await startHarness()
    const first = await logIn(h)
    await loadOtherHost(h, 'cross-site').expect(200)

    // Another tab of the allowed host (no decline) still connects there
    connectSocket(h.url, sessionCookie(first))
    await vi.waitFor(() => {
      expect(h.services.ssh.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: TEST_SSH.HOST, username: TEST_USERNAME })
      )
    })
    expect(h.services.ssh.connect).not.toHaveBeenCalledWith(
      expect.objectContaining({ host: OTHER_HOST })
    )
  })

  it('GET /ssh/host/ (ssh.host not allowed) leaves the session as it was', async () => {
    const h = await startHarness((config) => {
      config.ssh.host = OTHER_HOST
    })
    await logIn(h)
    const setSpy = vi.spyOn(h.store, 'set')

    const res = await h.agent
      .get('/ssh/host/')
      .set(SEC_FETCH_SITE, 'cross-site')
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)

    expect(setSpy).not.toHaveBeenCalled()
    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST })
    expect(injectedConfig(res.text)).toMatchObject({
      autoConnect: false,
      socket: { storedLogin: false }
    })
  })

  it.each(['same-site', 'cross-site'])('Sec-Fetch-Site: %s leaves the session', async (site) => {
    const h = await startHarness()
    await logIn(h)

    await loadOtherHost(h, site).expect(200)

    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST })
  })

  it.each(['same-origin', 'none'])('Sec-Fetch-Site: %s still clears the login', async (site) => {
    const h = await startHarness()
    await logIn(h)

    const res = await loadOtherHost(h, site).expect(200)

    const stored = await storedSession(h.store)
    expect(stored?.sshCredentials).toBeUndefined()
    expect(stored?.usedBasicAuth).not.toBe(true)
    // Nothing is left to decline, so the page asks nothing of its socket
    const socket = injectedConfig(res.text)['socket'] as Record<string, unknown>
    expect(socket['storedLogin']).toBeUndefined()
  })
})

/** Log in, then fail the SSH login so the session records it; returns the session cookie */
const recordFailure = async (h: Harness): Promise<string> => {
  vi.mocked(h.services.ssh.connect).mockResolvedValueOnce({
    ok: false,
    error: new Error(AUTH_ERROR)
  })
  const first = await logIn(h)
  connectSocket(h.url, sessionCookie(first))
  await vi.waitFor(async () => {
    expect((await storedSession(h.store))?.authFailed).toBe(true)
  })
  return sessionCookie(first)
}

describe('a cross-site Basic Auth request after a failed SSH login (#721)', () => {
  it('keeps the failure recorded and serves the login form', async () => {
    const h = await startHarness()
    const cookie = await recordFailure(h)

    const res = await h.agent
      .get(ALLOWED_PATH)
      .set(SEC_FETCH_SITE, 'cross-site')
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)

    const stored = await storedSession(h.store)
    expect(stored?.authFailed).toBe(true)
    expect(stored?.sshCredentials).toBeUndefined()
    expect(injectedConfig(res.text)).toMatchObject({ autoConnect: false })

    // The cached credentials are not used: the socket asks for a login
    const client = connectSocket(h.url, cookie, { storedLogin: false })
    await nextAuthRequest(client)
    expect(h.services.ssh.connect).toHaveBeenCalledTimes(1)
  })

  it('a same-origin request still clears the failure and asks for new credentials', async () => {
    const h = await startHarness()
    await recordFailure(h)

    await h.agent
      .get(ALLOWED_PATH)
      .set(SEC_FETCH_SITE, 'same-origin')
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(401)

    expect((await storedSession(h.store))?.authFailed).toBeUndefined()
  })
})

describe('a cross-site GET /ssh/ (#721)', () => {
  it('keeps the session env vars', async () => {
    const h = await startHarness()
    await logIn(h, { env: SEEDED_ENV })
    expect((await storedSession(h.store))?.envVars).toEqual({ LANG: 'C' })

    await h.agent.get('/ssh/').set(SEC_FETCH_SITE, 'cross-site').expect(200)

    expect((await storedSession(h.store))?.envVars).toEqual({ LANG: 'C' })
  })

  it('a same-origin GET /ssh/ still clears them', async () => {
    const h = await startHarness()
    await logIn(h, { env: SEEDED_ENV })

    await h.agent.get('/ssh/').set(SEC_FETCH_SITE, 'same-origin').expect(200)

    expect((await storedSession(h.store))?.envVars).toBeUndefined()
  })
})

describe('a stored POST login and cross-site GET /ssh/host/:host', () => {
  it('cannot be pointed at another target without Basic Auth', async () => {
    const h = await startHarness()
    await h.agent
      .post('/ssh/')
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_SSH.HOST })
      .expect(200)
    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST })

    // No Basic Auth and no user.* in config: the auth middleware answers 401
    await h.agent.get(OTHER_PATH).set(SEC_FETCH_SITE, 'cross-site').expect(401)

    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST })
  })
})

describe('a cross-site link to an allowed target', () => {
  it('still connects there with the browser\'s Basic Auth', async () => {
    const h = await startHarness()

    const res = await h.agent
      .get(ALLOWED_PATH)
      .set(SEC_FETCH_SITE, 'cross-site')
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)

    expect(injectedConfig(res.text)).toMatchObject({ autoConnect: true })
    connectSocket(h.url, sessionCookie(res))
    await vi.waitFor(() => {
      expect(h.services.ssh.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: TEST_SSH.HOST, username: TEST_USERNAME })
      )
    })
  })
})

const withConfigUser = (config: Config): void => {
  config.ssh.host = TEST_SSH.HOST
  config.user.name = TEST_USERNAME
  config.user.password = TEST_PASSWORD_ALT
}

describe('a cross-site link with server-configured user.* credentials (#721)', () => {
  it('does not replace the user\'s own POST login', async () => {
    const h = await startHarness(withConfigUser)
    const posted = { username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_SSH.HOST }
    await h.agent.post('/ssh/').send(posted).expect(200)
    const setSpy = vi.spyOn(h.store, 'set')

    const res = await h.agent.get('/ssh/host/').set(SEC_FETCH_SITE, 'cross-site').expect(200)

    expect(setSpy).not.toHaveBeenCalled()
    const stored = await storedSession(h.store)
    expect(stored?.authMethod).toBe('POST')
    expect(stored?.sshCredentials).toMatchObject({ password: TEST_PASSWORD })
    expect(injectedConfig(res.text)).toMatchObject({
      autoConnect: false,
      socket: { storedLogin: false }
    })
  })

  it('a same-origin page load still logs in with them', async () => {
    const h = await startHarness(withConfigUser)
    await h.agent
      .post('/ssh/')
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_SSH.HOST })
      .expect(200)

    await h.agent.get('/ssh/host/').set(SEC_FETCH_SITE, 'same-origin').expect(200)

    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({
      password: TEST_PASSWORD_ALT
    })
  })
})
