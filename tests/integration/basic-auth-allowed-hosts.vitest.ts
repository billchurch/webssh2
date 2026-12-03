// tests/integration/basic-auth-allowed-hosts.vitest.ts
// Basic Auth credentials sent with GET /ssh/host/:host are kept for the
// socket's auto-connect only when the target is allowed
// (ssh.basicAuthAllowedHosts, else ssh.host, else ssh.allowedSubnets). A
// target that is not allowed gets the page with the host prefilled and the
// manual login form, and the socket never connects with those credentials.
// Runs through the real session middleware and store.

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
  TEST_SESSION_SECRET_VALID,
  TEST_NETWORK,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const OTHER_HOST = 'other.example'

interface Harness {
  readonly store: EphemeralSessionStore
  readonly services: Services
  readonly agent: ReturnType<typeof request.agent>
  readonly url: string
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

const startHarness = async (configure: (config: Config) => void = () => undefined): Promise<Harness> => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  configure(config)
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)

  const app = express()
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

const storedSession = (store: EphemeralSessionStore): Promise<(SessionData & AuthSession) | undefined> =>
  new Promise((resolve, reject) => {
    store.all((error, sessions) => {
      if (error !== undefined && error !== null) {
        reject(error instanceof Error ? error : new Error('unexpected error'))
        return
      }
      const list = Array.isArray(sessions) ? sessions : []
      resolve(list[0] as (SessionData & AuthSession) | undefined)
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

describe('Basic Auth on GET /ssh/host/:host with a target that is not allowed', () => {
  it('neither stores the credentials nor auto-connects to an arbitrary host (defaults)', async () => {
    const h = await startHarness()

    const res = await h.agent.get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)

    const stored = await storedSession(h.store)
    expect(stored?.sshCredentials).toBeUndefined()
    expect(stored?.usedBasicAuth).not.toBe(true)

    // The page still serves with the host locked in and no password in it
    expect(res.text).not.toContain(TEST_PASSWORD)
    const config = injectedConfig(res.text)
    expect(config).toMatchObject({ connectionMode: 'host-locked', lockedHost: OTHER_HOST, lockedPort: 22 })
    // Only the default term, never stored host or credentials
    expect(config['ssh']).toEqual({ sshterm: 'xterm-256color' })

    // The socket asks for credentials instead of connecting
    const client = connectSocket(h.url, sessionCookie(res))
    await nextAuthRequest(client)
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })

  it('never writes the credentials to the store, not even briefly', async () => {
    const h = await startHarness()
    const setSpy = vi.spyOn(h.store, 'set')

    await h.agent.get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)

    expect(setSpy).toHaveBeenCalled()
    for (const [, data] of setSpy.mock.calls) {
      expect(JSON.stringify(data)).not.toContain(TEST_PASSWORD)
      expect((data as AuthSession).sshCredentials).toBeUndefined()
    }
  })

  it('drops credentials an earlier allowed request stored when the next one names another host', async () => {
    const h = await startHarness((config) => {
      config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
    })

    await h.agent.get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST })

    const res = await h.agent.get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    const stored = await storedSession(h.store)
    expect(stored?.sshCredentials).toBeUndefined()
    expect(stored?.usedBasicAuth).not.toBe(true)

    const client = connectSocket(h.url, sessionCookie(res))
    await nextAuthRequest(client)
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })
})

describe('Basic Auth on GET /ssh/host/:host with an allowed target', () => {
  it('stores the credentials and auto-connects to a listed host', async () => {
    const h = await startHarness((config) => {
      config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
    })

    const res = await h.agent.get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      username: TEST_USERNAME
    })

    connectSocket(h.url, sessionCookie(res))
    await vi.waitFor(() => {
      expect(h.services.ssh.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: TEST_SSH.HOST, port: TEST_SSH.PORT, username: TEST_USERNAME })
      )
    })
  })

  it('stores the credentials for ssh.host when no list is set', async () => {
    const h = await startHarness((config) => {
      config.ssh.host = TEST_SSH.HOST
    })

    await h.agent.get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store))?.usedBasicAuth).toBe(true)
  })
})
