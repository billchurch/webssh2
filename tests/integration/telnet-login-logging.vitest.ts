// tests/integration/telnet-login-logging.vitest.ts
// Through the real telnet Socket.IO namespace: a telnet login is logged as
// protocol "telnet", and opening the TCP connection is not an auth_success.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import request from 'supertest'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { createTelnetRoutes } from '../../app/routes/telnet-routes.js'
import { configureTelnetNamespace } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { DEFAULTS, TELNET_DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Services, TelnetConnectionConfig } from '../../app/services/interfaces.js'
import { createMockServices } from '../test-utils.js'
import {
  TEST_NETWORK,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const TELNET_PORT = 23
const servers: HttpServer[] = []
const clients: ClientSocket[] = []

afterEach(async () => {
  vi.restoreAllMocks()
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

const logRecords = (chunks: readonly string[]): Array<Record<string, unknown>> =>
  chunks
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)

describe('telnet login logging through the socket', () => {
  it('logs protocol telnet and a session_start, never auth_success, on connect', async () => {
    const stdout: string[] = []
    const realWrite = process.stdout.write.bind(process.stdout)
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      const text = String(chunk)
      if (text.startsWith('{')) {
        stdout.push(text)
        return true
      }
      return realWrite(text)
    })

    const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
    if (config.telnet === undefined) {
      throw new Error('expected a telnet config block')
    }
    config.telnet.enabled = true
    const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
    const sessionMiddleware = createSessionMiddleware(config, store)
    const app = express()
    app.use(sessionMiddleware)
    app.use('/telnet', createTelnetRoutes(config))
    const server = createServer(app)
    servers.push(server)

    const services = createMockServices() as Services
    const connect = vi.fn((_cfg: TelnetConnectionConfig) =>
      Promise.resolve({ ok: true, value: { id: 'telnet-conn' } })
    )
    services.telnet = {
      connect,
      shell: vi.fn(() => Promise.resolve({ ok: false, error: new Error('no shell in test') })),
      resize: vi.fn(() => ({ ok: true, value: undefined })),
      disconnect: vi.fn(() => Promise.resolve({ ok: true, value: undefined })),
      getConnectionStatus: vi.fn(() => ({ ok: true, value: null }))
    } as unknown as NonNullable<Services['telnet']>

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
    const url = `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`

    const page = await request(server).get('/telnet/').expect(200)
    const header = page.headers['set-cookie'] as string[] | string | undefined
    const cookie = [header ?? []].flat()
      .find((c) => c.startsWith(`${DEFAULTS.SESSION_COOKIE_NAME}=`))?.split(';')[0] ?? ''

    const client = ioClient(url, {
      path: TELNET_DEFAULTS.IO_PATH,
      transports: ['websocket'],
      extraHeaders: { Cookie: cookie },
      reconnection: false,
      forceNew: true
    })
    clients.push(client)
    await new Promise<void>((resolve) => {
      client.on(SOCKET_EVENTS.AUTHENTICATION, (payload: { action?: string }) => {
        if (payload.action === 'request_auth') {
          resolve()
        }
      })
    })
    client.emit(SOCKET_EVENTS.AUTH, {
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: TELNET_PORT
    })

    await vi.waitFor(() => {
      expect(logRecords(stdout).some((r) => r['event'] === 'session_start')).toBe(true)
    })
    const records = logRecords(stdout).filter((r) => r['request_id'] === client.id)
    expect(records.length).toBeGreaterThan(0)
    for (const record of records) {
      expect(record['protocol']).toBe('telnet')
    }
    expect(records.map((r) => r['event'])).not.toContain('auth_success')
    expect(connect.mock.calls[0]?.[0].onLoginResult).toBeTypeOf('function')
  })
})
