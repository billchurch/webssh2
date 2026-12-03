// tests/unit/security/sso-default-credentials.vitest.ts
// The SSO middleware fills a POST's missing fields from user.name/user.password.
// The configured password must only ever go with the configured username: a
// POST that names any other account must not pick it up.

import { describe, it, expect } from 'vitest'
import express, { type Application, type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'
import { createRoutesV2 } from '../../../app/routes/routes-v2.js'
import { createBodyParserMiddleware } from '../../../app/middleware/body-parser.middleware.js'
import { createSSOAuthMiddleware } from '../../../app/middleware/sso.middleware.js'
import { POST_CREDENTIALS_ERROR } from '../../../app/routes/handlers/ssh-handler.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import { DEFAULTS } from '../../../app/constants/index.js'
import type { Config } from '../../../app/types/config.js'
import {
  CONFIG_USERNAME,
  TEST_OPERATOR_PASSWORD,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_USERNAME
} from '../../test-constants.js'

const CONFIGURED_HOST = 'ssh.internal.example'
const CONFIGURED_PORT = 22

type TestSession = Record<string, unknown>

interface Captured {
  body: unknown
  configCredentials: unknown
}

function makeConfig(ssoEnabled = true): Config {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.host = CONFIGURED_HOST
  config.ssh.port = CONFIGURED_PORT
  config.user.name = CONFIG_USERNAME
  config.user.password = TEST_OPERATOR_PASSWORD
  config.sso.enabled = ssoEnabled
  config.sso.csrfProtection = false
  return config
}

function makeApp(config: Config, session: TestSession, captured: Captured): Application {
  const app = express()
  app.use((req: Request, _res: Response, next: NextFunction) => {
    ;(req as unknown as { session: TestSession }).session = session
    next()
  })
  app.use(createBodyParserMiddleware())
  if (config.sso.enabled) {
    app.use(createSSOAuthMiddleware(config))
  }
  app.use((req: Request, res: Response, next: NextFunction) => {
    captured.body = structuredClone(req.body as unknown)
    captured.configCredentials = res.locals['webssh2ConfigCredentials']
    next()
  })
  app.use('/ssh', createRoutesV2(config))
  return app
}

function newCaptured(): Captured {
  return { body: undefined, configCredentials: undefined }
}

function sessionCredentials(session: TestSession): Record<string, unknown> | undefined {
  return session['sshCredentials'] as Record<string, unknown> | undefined
}

function postForm(
  config: Config,
  session: TestSession,
  captured: Captured,
  body: object
): request.Test {
  return request(makeApp(config, session, captured)).post('/ssh').type('form').send(body)
}

describe('SSO default credentials only fill the configured account', () => {
  it('fills both fields and pins the target when the POST has neither', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(), session, captured, {})

    expect(res.status).toBe(200)
    expect(captured.configCredentials).toBe(true)
    expect(sessionCredentials(session)).toMatchObject({
      username: CONFIG_USERNAME,
      password: TEST_OPERATOR_PASSWORD,
      host: CONFIGURED_HOST,
      credentialSource: 'config'
    })
  })

  it.each([
    ['the exact configured name', CONFIG_USERNAME],
    ['the configured name with padding the parser trims', `  ${CONFIG_USERNAME} `],
    ['an empty username', ''],
    ['a whitespace-only username', '   ']
  ])('fills the password and pins the target for %s', async (_label, username) => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(), session, captured, { username })

    expect(res.status).toBe(200)
    expect(captured.configCredentials).toBe(true)
    expect(sessionCredentials(session)).toMatchObject({
      username: CONFIG_USERNAME,
      password: TEST_OPERATOR_PASSWORD,
      host: CONFIGURED_HOST,
      credentialSource: 'config'
    })
  })

  it.each([
    ['another account', TEST_USERNAME],
    ['the configured name in another case', CONFIG_USERNAME.toUpperCase()],
    ['the configured name as a prefix', `${CONFIG_USERNAME}x`],
    ['root', 'root']
  ])('fills nothing and rejects a POST naming %s without a password', async (_label, username) => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(), session, captured, { username })

    expect(captured.configCredentials).toBeUndefined()
    expect(captured.body).toEqual({ username })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: POST_CREDENTIALS_ERROR })
    expect(sessionCredentials(session)).toBeUndefined()
  })

  it('fills nothing for another account posted as JSON', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await request(makeApp(makeConfig(), session, captured))
      .post('/ssh')
      .send({ username: TEST_USERNAME, password: '' })

    expect(captured.configCredentials).toBeUndefined()
    expect(captured.body).toEqual({ username: TEST_USERNAME, password: '' })
    expect(res.status).toBe(400)
    expect(sessionCredentials(session)).toBeUndefined()
  })

  it.each([
    ['a duplicated form field', 'username=root&username=configuser'],
    ['an array form field', 'username[]=configuser'],
    ['a nested form field', 'username[a]=configuser']
  ])('fills nothing for %s', async (_label, raw) => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await request(makeApp(makeConfig(), session, captured))
      .post('/ssh')
      .type('form')
      .send(raw)

    expect(captured.configCredentials).toBeUndefined()
    expect(JSON.stringify(captured.body)).not.toContain(TEST_OPERATOR_PASSWORD)
    expect(res.status).toBe(400)
    expect(sessionCredentials(session)).toBeUndefined()
  })

  it.each([
    ['a JSON array username', { username: [CONFIG_USERNAME] }],
    ['a JSON object username', { username: { toString: CONFIG_USERNAME } }],
    ['a JSON number username', { username: 0 }],
    ['a JSON boolean username', { username: false }]
  ])('fills nothing for %s', async (_label, body) => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await request(makeApp(makeConfig(), session, captured)).post('/ssh').send(body)

    expect(captured.configCredentials).toBeUndefined()
    expect(JSON.stringify(captured.body)).not.toContain(TEST_OPERATOR_PASSWORD)
    expect(res.status).toBe(400)
    expect(sessionCredentials(session)).toBeUndefined()
  })

  it('ignores a username carried in the query string', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await request(makeApp(makeConfig(), session, captured))
      .post(`/ssh?username=${TEST_USERNAME}`)
      .type('form')
      .send({})

    expect(res.status).toBe(200)
    expect(sessionCredentials(session)).toMatchObject({
      username: CONFIG_USERNAME,
      credentialSource: 'config'
    })
  })

  it('does not read a username from a JSON __proto__ key', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await request(makeApp(makeConfig(), session, captured))
      .post('/ssh')
      .set('Content-Type', 'application/json')
      .send(`{"__proto__":{"username":"${TEST_USERNAME}"}}`)

    expect(res.status).toBe(200)
    expect(sessionCredentials(session)).toMatchObject({
      username: CONFIG_USERNAME,
      credentialSource: 'config'
    })
  })

  it('fills user.name for a password-only POST and pins the target', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(), session, captured, { password: TEST_PASSWORD })

    expect(res.status).toBe(200)
    expect(captured.configCredentials).toBe(true)
    expect(captured.body).toEqual({ username: CONFIG_USERNAME, password: TEST_PASSWORD })
    expect(sessionCredentials(session)).toMatchObject({
      username: CONFIG_USERNAME,
      password: TEST_PASSWORD,
      host: CONFIGURED_HOST,
      credentialSource: 'config'
    })
  })

  it('keeps a password-only POST pinned to the configured target', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await request(makeApp(makeConfig(), session, captured))
      .post('/ssh/host/other.example')
      .type('form')
      .send({ password: TEST_PASSWORD })

    expect(res.status).toBe(403)
    expect(sessionCredentials(session)).toBeUndefined()
  })

  it('fills nothing when another username comes with an empty password', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(), session, captured, {
      username: TEST_USERNAME,
      password: ''
    })

    expect(captured.configCredentials).toBeUndefined()
    expect(captured.body).toEqual({ username: TEST_USERNAME, password: '' })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: POST_CREDENTIALS_ERROR })
  })

  it('treats a full user POST as the user\'s own credentials', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(), session, captured, {
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })

    expect(res.status).toBe(200)
    expect(captured.configCredentials).toBeUndefined()
    expect(sessionCredentials(session)).toMatchObject({ username: TEST_USERNAME })
    expect(sessionCredentials(session)?.['credentialSource']).toBeUndefined()
  })

  it('leaves POSTs alone when SSO is disabled', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    const res = await postForm(makeConfig(false), session, captured, { username: TEST_USERNAME })

    expect(captured.configCredentials).toBeUndefined()
    expect(captured.body).toEqual({ username: TEST_USERNAME })
    expect(res.status).toBe(400)
  })

  it('leaves requests carrying SSO headers to the header path', async () => {
    const session: TestSession = {}
    const captured = newCaptured()
    await request(makeApp(makeConfig(), session, captured))
      .post('/ssh')
      .set(DEFAULTS.SSO_HEADERS.USERNAME, TEST_USERNAME)
      .set(DEFAULTS.SSO_HEADERS.PASSWORD, TEST_PASSWORD)
      .type('form')
      .send({ username: TEST_USERNAME })

    expect(captured.configCredentials).toBeUndefined()
    expect(captured.body).toEqual({ username: TEST_USERNAME })
  })
})
