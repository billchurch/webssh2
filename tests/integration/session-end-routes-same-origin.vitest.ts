// tests/integration/session-end-routes-same-origin.vitest.ts
// GET /ssh/reauth and /ssh/force-reconnect end the session's login, so
// another site must not be able to send them with an <img> or a link (#717).
// They take the same same-origin guard as /ssh/clear-credentials.

import { describe, it, expect } from 'vitest'
import express, { type Application, type Request } from 'express'
import request from 'supertest'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { HTTP } from '../../app/constants/index.js'
import type { AuthSession } from '../../app/auth/auth-utils.js'
import {
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

type SessionRequest = Request & { session: AuthSession }

function buildApp(): Application {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  const app = express()
  app.use(createSessionMiddleware(config))

  app.get('/test/seed', (req, res) => {
    const { session } = req as SessionRequest
    session.sshCredentials = {
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    }
    session.authMethod = 'POST'
    res.sendStatus(204)
  })

  app.get('/test/has-login', (req, res) => {
    const { session } = req as SessionRequest
    res.json({ hasLogin: session.sshCredentials !== undefined })
  })

  app.use('/ssh', createRoutesV2(config))
  return app
}

const hasLogin = async (agent: ReturnType<typeof request.agent>): Promise<boolean> => {
  const res = await agent.get('/test/has-login').expect(200)
  return (res.body as { hasLogin: boolean }).hasLogin
}

interface SessionEndRoute {
  readonly path: string
  readonly status: number
}

const FOUND = 302

const ROUTES: readonly SessionEndRoute[] = [
  { path: '/ssh/reauth', status: FOUND },
  { path: '/ssh/force-reconnect', status: HTTP.UNAUTHORIZED }
]

const REFUSED: ReadonlyArray<[string, Record<string, string>]> = [
  ['a cross-site <img>', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'image' }],
  ['a cross-site navigation', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }],
  ['a same-site page (sibling subdomain)', { 'Sec-Fetch-Site': 'same-site' }],
  ['an Origin without Sec-Fetch-Site', { Origin: 'https://evil.example' }]
]

const ACCEPTED: ReadonlyArray<[string, Record<string, string>]> = [
  ['a link on the gateway page', { 'Sec-Fetch-Site': 'same-origin' }],
  ['a typed URL or bookmark', { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' }],
  ['a non-browser client', {}]
]

describe.each(ROUTES)('GET $path', ({ path, status }) => {
  it.each(REFUSED)('refuses %s and keeps the login', async (_label, headers) => {
    const agent = request.agent(buildApp())
    await agent.get('/test/seed').expect(204)

    const res = await agent.get(path).set(headers)

    expect(res.status).toBe(HTTP.FORBIDDEN)
    expect(res.body).toEqual({ error: HTTP.FORBIDDEN_MESSAGE })
    expect(await hasLogin(agent)).toBe(true)
  })

  it.each(ACCEPTED)('ends the login for %s', async (_label, headers) => {
    const agent = request.agent(buildApp())
    await agent.get('/test/seed').expect(204)

    await agent.get(path).set(headers).expect(status)

    expect(await hasLogin(agent)).toBe(false)
  })
})

// Express also routes HEAD, upper case and a trailing slash to these
// handlers; the guard must run for each
describe('GET /ssh/reauth and /ssh/force-reconnect variants', () => {
  const VARIANTS: ReadonlyArray<[string, (agent: ReturnType<typeof request.agent>) => request.Test]> = [
    ['HEAD /ssh/reauth', (agent) => agent.head('/ssh/reauth')],
    ['HEAD /ssh/force-reconnect', (agent) => agent.head('/ssh/force-reconnect')],
    ['GET /ssh/REAUTH/', (agent) => agent.get('/ssh/REAUTH/')],
    ['GET /ssh/Force-Reconnect/', (agent) => agent.get('/ssh/Force-Reconnect/')]
  ]

  it.each(VARIANTS)('refuses a cross-site %s and keeps the login', async (_label, send) => {
    const agent = request.agent(buildApp())
    await agent.get('/test/seed').expect(204)

    await send(agent).set('Sec-Fetch-Site', 'cross-site').expect(HTTP.FORBIDDEN)

    expect(await hasLogin(agent)).toBe(true)
  })

  it('reads padded, mixed-case Sec-Fetch-Site values', async () => {
    const agent = request.agent(buildApp())
    await agent.get('/test/seed').expect(204)

    await agent.get('/ssh/reauth').set('Sec-Fetch-Site', ' Cross-Site ').expect(HTTP.FORBIDDEN)
    expect(await hasLogin(agent)).toBe(true)

    await agent.get('/ssh/reauth').set('Sec-Fetch-Site', ' Same-Origin ').expect(FOUND)
    expect(await hasLogin(agent)).toBe(false)
  })
})
