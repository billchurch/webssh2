// tests/integration/syslog-socket-churn.vitest.ts
// With syslog logging on, opening and closing many Socket.IO connections
// reuses the process's one syslog connection instead of adding one per
// socket, and the per-client log rate limit holds across reconnects.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { configureSocketIO } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { DEFAULTS } from '../../app/constants/index.js'
import { shutdownLogging } from '../../app/logger.js'
import type { Config, LoggingControlsConfig } from '../../app/types/config.js'
import type { Services } from '../../app/services/interfaces.js'
import { createMockServices } from '../test-utils.js'
import { startSyslogSink, type SyslogSink } from '../syslog-sink.js'
import { TEST_NETWORK, TEST_SESSION_SECRET_VALID } from '../test-constants.js'

const SOCKET_COUNT = 60

const servers: HttpServer[] = []
const sinks: SyslogSink[] = []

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
  shutdownLogging()
  await Promise.all(sinks.splice(0).map((sink) => sink.close()))
})

const startGateway = async (sink: SyslogSink, controls?: LoggingControlsConfig): Promise<string> => {
  const base = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  const config: Config = {
    ...base,
    logging: {
      ...base.logging,
      ...(controls === undefined ? {} : { controls }),
      stdout: { enabled: false },
      syslog: { enabled: true, host: sink.host, port: sink.port }
    }
  }
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)
  const app = express()
  app.use(sessionMiddleware)

  const server = createServer(app)
  servers.push(server)
  const io = configureSocketIO(server, sessionMiddleware, {
    getCorsConfig: () => ({ origin: ['*'], methods: ['GET', 'POST'], credentials: true })
  })
  initSocket(io as Parameters<typeof initSocket>[0], config, createMockServices() as Services)

  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`
}

const openAndClose = (url: string, forwardedFor?: string): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const client: ClientSocket = ioClient(url, {
      path: DEFAULTS.IO_PATH,
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      ...(forwardedFor === undefined ? {} : { extraHeaders: { 'X-Forwarded-For': forwardedFor } })
    })
    client.once('connect', () => {
      client.disconnect()
      resolve()
    })
    client.once('connect_error', (error) => {
      client.close()
      reject(error)
    })
  })

const countEvents = (sink: SyslogSink, event: string): number =>
  sink.received().split(`event="${event}"`).length - 1

describe('syslog logging under socket churn', () => {
  it('does not open a syslog connection per Socket.IO connection', async () => {
    const sink = await startSyslogSink()
    sinks.push(sink)
    const url = await startGateway(sink)

    for (let i = 0; i < SOCKET_COUNT; i += 1) {
      await openAndClose(url)
    }

    await vi.waitFor(() => {
      expect(countEvents(sink, 'session_init')).toBe(SOCKET_COUNT)
    })
    expect(sink.acceptedConnections()).toBe(1)
    expect(sink.openConnections()).toBe(1)
  })

  it('applies a rate-limit rule across the sockets of one client', async () => {
    const sink = await startSyslogSink()
    sinks.push(sink)
    const url = await startGateway(sink, {
      rateLimit: { rules: [{ target: 'session_init', limit: 5, intervalMs: 60_000 }] }
    })

    for (let i = 0; i < 20; i += 1) {
      await openAndClose(url)
    }

    // Wait until the sink has caught up with the allowed records
    await vi.waitFor(() => {
      expect(countEvents(sink, 'session_init')).toBe(5)
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(countEvents(sink, 'session_init')).toBe(5)
    expect(sink.acceptedConnections()).toBe(1)
  })

  it('keeps one allowance for a client that sends a different X-Forwarded-For per socket', async () => {
    const sink = await startSyslogSink()
    sinks.push(sink)
    // No proxy is trusted (the default), so the header must not matter
    const url = await startGateway(sink, {
      rateLimit: { rules: [{ target: 'session_init', limit: 5, intervalMs: 60_000 }] }
    })

    for (let i = 0; i < 40; i += 1) {
      await openAndClose(url, `${TEST_NETWORK.FORWARDED_IP_PREFIX}${i + 1}`)
    }

    await vi.waitFor(() => {
      expect(countEvents(sink, 'session_init')).toBe(5)
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(countEvents(sink, 'session_init')).toBe(5)
    expect(sink.received()).not.toContain(TEST_NETWORK.FORWARDED_IP_PREFIX)
    expect(sink.received()).toContain(`client_ip="${TEST_NETWORK.LOOPBACK_IP}"`)
  })

  it.each([',', ' , ', 'garbage'])(
    'still logs a socket that sends X-Forwarded-For %j',
    async (forwardedFor) => {
      const sink = await startSyslogSink()
      sinks.push(sink)
      const url = await startGateway(sink)

      await openAndClose(url, forwardedFor)

      await vi.waitFor(() => {
        expect(countEvents(sink, 'session_init')).toBe(1)
      })
      expect(sink.received()).toContain(`client_ip="${TEST_NETWORK.LOOPBACK_IP}"`)
    }
  )
})
