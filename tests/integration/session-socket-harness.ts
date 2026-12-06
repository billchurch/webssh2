// tests/integration/session-socket-harness.ts
// Shared harness for integration tests that drive the SSH routes and the
// Socket.IO server through the real session middleware and store: start a
// server, read the stored session, open a socket with the session cookie,
// and read the config the server injected into the page.

import { afterEach } from 'vitest'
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
import { TEST_SESSION_SECRET_VALID, TEST_NETWORK } from '../test-constants.js'

export interface Harness {
  readonly store: EphemeralSessionStore
  readonly services: Services
  readonly agent: ReturnType<typeof request.agent>
  readonly url: string
}

export type StoredSession = SessionData & AuthSession

const servers: HttpServer[] = []
const clients: ClientSocket[] = []

/** Closes every server and socket the harness opened; registered on import */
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

export const startHarness = async (
  configure: (config: Config) => void = () => undefined
): Promise<Harness> => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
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

export const storedSession = (store: EphemeralSessionStore): Promise<StoredSession | undefined> =>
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

export const sessionCookie = (res: request.Response): string => {
  const header = res.headers['set-cookie'] as string[] | string | undefined
  const cookies = header === undefined ? [] : [header].flat()
  const cookie = cookies.find((c) => c.startsWith(`${DEFAULTS.SESSION_COOKIE_NAME}=`))
  if (cookie === undefined) {
    throw new Error('expected a session cookie')
  }
  return cookie.split(';')[0] ?? ''
}

export const connectSocket = (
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

export const nextAuthRequest = (client: ClientSocket): Promise<void> =>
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
export const injectedConfig = (html: string): Record<string, unknown> => {
  const match = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (match?.[1] === undefined) {
    throw new Error('expected an injected config block')
  }
  return JSON.parse(match[1]) as Record<string, unknown>
}
