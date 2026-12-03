// tests/unit/routes/ssh-entry-points.vitest.ts
// SSH targets are parsed once where they enter: the HTTP routes and the
// socket's authenticate event. Each behaviour change listed in the PR for
// parse-once (docs/adr/0013) has a case here.

import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import express, { type Application, type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'
import { createRoutesV2 } from '../../../app/routes/routes-v2.js'
import { createBodyParserMiddleware } from '../../../app/middleware/body-parser.middleware.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import socketHandler from '../../../app/socket-v2.js'
import { SOCKET_EVENTS } from '../../../app/constants/socket-events.js'
import type { Config } from '../../../app/types/config.js'
import type { Services } from '../../../app/services/interfaces.js'
import {
  createMockIO,
  createMockSocket,
  createMockConfig,
  trackEmittedEvents,
  waitForAsync
} from '../socket-v2-test-utils.js'
import { createMockServices } from '../../test-utils.js'
import { POST_CREDENTIALS_ERROR } from '../../../app/routes/handlers/ssh-handler.js'
import { resolveTargetDefaults } from '../../../app/socket/adapters/service-socket-adapter.js'
import {
  TEST_CUSTOM_PORTS,
  TEST_PASSWORD,
  TEST_PORTS,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../../test-constants.js'

const CONFIG_PORT = TEST_PORTS.sshServerUnit
const CONFIG_TERM = 'xterm-256color'

type TestSession = Record<string, unknown>

function makeConfig(): Config {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.host = TEST_SSH.HOST
  config.ssh.port = CONFIG_PORT
  config.ssh.term = CONFIG_TERM
  return config
}

function makeApp(session: TestSession): Application {
  const app = express()
  app.use((req: Request, _res: Response, next: NextFunction) => {
    ;(req as unknown as { session: TestSession }).session = session
    next()
  })
  app.use(createBodyParserMiddleware())
  app.use('/ssh', createRoutesV2(makeConfig()))
  return app
}

const stored = (session: TestSession): Record<string, unknown> | undefined =>
  session['sshCredentials'] as Record<string, unknown> | undefined

const get = (path: string, session: TestSession = {}): request.Test =>
  request(makeApp(session)).get(path).auth(TEST_USERNAME, TEST_PASSWORD)

const post = (body: Record<string, unknown>, session: TestSession = {}): request.Test =>
  request(makeApp(session))
    .post('/ssh')
    .send({ username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_SSH.HOST, ...body })

interface SocketAuthOutcome {
  services: Services
  result: { success: boolean; message?: string }
}

const authenticate = async (payload: Record<string, unknown>): Promise<SocketAuthOutcome> => {
  const io = createMockIO()
  const socket = createMockSocket('entry-point-socket')
  const services = createMockServices({ authSucceeds: true, sshConnectSucceeds: true }) as Services
  const config = { ...createMockConfig(), ssh: { ...createMockConfig().ssh, port: CONFIG_PORT } }
  socketHandler(io as never, config as never, services)
  const onConnection = io.on.mock.calls[0]?.[1] as (socket: unknown) => void
  onConnection(socket)
  const events = trackEmittedEvents(socket)

  EventEmitter.prototype.emit.call(socket, SOCKET_EVENTS.AUTH, payload)
  await waitForAsync(3)

  const results = events.filter(e => {
    const body = e.payload as { action?: string } | undefined
    return e.event === SOCKET_EVENTS.AUTHENTICATION && body?.action === 'auth_result'
  })
  return { services, result: results.at(-1)?.payload as SocketAuthOutcome['result'] }
}

describe('GET /ssh/host/:host', () => {
  it.each([
    ['22abc'],
    ['22.5'],
    ['0'],
    ['70000']
  ])('answers port=%s with 400 "Invalid port", never truncating or clamping', async (port) => {
    const res = await get(`/ssh/host/${TEST_SSH.HOST}?port=${port}`)

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid port' })
  })

  it('answers a host with whitespace with 400 "Invalid host"', async () => {
    const res = await get('/ssh/host/bad%20host')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid host' })
  })

  it('uses config.ssh.port when the query has no port', async () => {
    const session: TestSession = {}
    const res = await get(`/ssh/host/${TEST_SSH.HOST}`, session)

    expect(res.status).toBe(200)
    expect(stored(session)).toMatchObject({ host: TEST_SSH.HOST, port: CONFIG_PORT })
  })

  it('replaces an invalid sshterm with config.ssh.term', async () => {
    const session: TestSession = {}
    const res = await get(`/ssh/host/${TEST_SSH.HOST}?sshterm=bad%20term`, session)

    expect(res.status).toBe(200)
    expect(stored(session)).toMatchObject({ term: CONFIG_TERM })
  })

  it('keeps a valid sshterm', async () => {
    const session: TestSession = {}
    await get(`/ssh/host/${TEST_SSH.HOST}?sshterm=vt100`, session)

    expect(stored(session)).toMatchObject({ term: 'vt100' })
  })
})

describe('POST /ssh', () => {
  it.each([
    [0],
    [70000],
    [22.5],
    [-1]
  ])('answers a JSON numeric port %s with 400 "Invalid port"', async (port) => {
    const session: TestSession = {}
    const res = await post({ port }, session)

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid port' })
    expect(stored(session)).toBeUndefined()
  })

  it('answers a malformed string port with 400 "Invalid port"', async () => {
    const res = await post({ port: '22abc' })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Invalid port' })
  })

  it('accepts a numeric port and stores the parsed target', async () => {
    const session: TestSession = {}
    const res = await post({ port: TEST_SSH.PORT, sshterm: 'bad term' }, session)

    expect(res.status).toBe(200)
    expect(stored(session)).toMatchObject({
      username: TEST_USERNAME,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      term: CONFIG_TERM
    })
  })

  it('keeps the generic credentials message for missing credentials', async () => {
    const res = await request(makeApp({})).post('/ssh').send({ username: TEST_USERNAME })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: POST_CREDENTIALS_ERROR })
  })
})

describe('POST /ssh/host/:host', () => {
  it('uses the URL host when the body host is empty', async () => {
    const session: TestSession = {}
    const res = await request(makeApp(session))
      .post(`/ssh/host/${TEST_SSH.HOST}`)
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD, host: '' })

    expect(res.status).toBe(200)
    expect(stored(session)).toMatchObject({ host: TEST_SSH.HOST })
  })
})

describe('socket target defaults', () => {
  it('uses ssh.port and ssh.term on the SSH socket', () => {
    const config = makeConfig()
    expect(resolveTargetDefaults(config, 'ssh').ssh).toMatchObject({ port: CONFIG_PORT, term: CONFIG_TERM })
  })

  it('uses telnet.defaultPort and telnet.term on the telnet socket', () => {
    const config = makeConfig()
    config.telnet = { ...config.telnet, defaultPort: TEST_CUSTOM_PORTS.port1, term: 'vt100' } as NonNullable<Config['telnet']>
    expect(resolveTargetDefaults(config, 'telnet').ssh).toEqual({ port: TEST_CUSTOM_PORTS.port1, term: 'vt100' })
  })
})

describe('socket authenticate', () => {
  it('uses config.ssh.port when the payload has no port', async () => {
    const { services, result } = await authenticate({
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST
    })

    expect(result.success).toBe(true)
    expect(services.ssh.connect).toHaveBeenCalledWith(expect.objectContaining({
      host: TEST_SSH.HOST,
      port: CONFIG_PORT
    }))
  })

  it('names a bad port "Invalid port"', async () => {
    const { services, result } = await authenticate({
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: '22abc'
    })

    expect(result).toMatchObject({ success: false, message: 'Invalid port' })
    expect(services.auth.authenticate).not.toHaveBeenCalled()
  })

  it('replaces an invalid term instead of refusing the login', async () => {
    const { result } = await authenticate({
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      term: 'bad term'
    })

    expect(result.success).toBe(true)
  })
})
