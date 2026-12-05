// tests/integration/url-credentials-refused.vitest.ts
// A link alone must not log a browser in: the page routes refuse a
// password, private key or passphrase in the query string, which the
// bundled client would otherwise use to connect on load.

import { describe, expect, it } from 'vitest'
import express, { type Application } from 'express'
import request from 'supertest'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { createBodyParserMiddleware } from '../../app/middleware/body-parser.middleware.js'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { createTelnetRoutes } from '../../app/routes/telnet-routes.js'
import { DEFAULTS, HTTP } from '../../app/constants/index.js'
import { createAppAsync } from '../../app/app.js'
import { URL_CREDENTIALS_REFUSED_MESSAGE } from '../../app/security/url-credentials.js'
import {
  TEST_PASSPHRASE,
  TEST_PASSWORD,
  TEST_PRIVATE_KEY,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const buildApp = (allowedPostOrigins: string[] = []): Application => {
  const secret: string = TEST_SESSION_SECRET_VALID
  const config = createDefaultConfig(secret)
  config.csp.mode = 'off'
  config.http.allowedPostOrigins = allowedPostOrigins
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  if (config.telnet !== undefined) {
    config.telnet.enabled = true
  }
  const app = express()
  app.use(createSessionMiddleware(config))
  app.use(createBodyParserMiddleware())
  app.use('/ssh', createRoutesV2(config))
  app.use('/telnet', createTelnetRoutes(config))
  return app
}

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString()

const LOGIN_LINK = query({
  host: TEST_SSH.HOST,
  username: TEST_USERNAME,
  password: TEST_PASSWORD
})

const PAGE_ROUTES = ['/ssh', '/ssh/', `/ssh/host/${TEST_SSH.HOST}`, '/telnet/', `/telnet/host/${TEST_SSH.HOST}`]

const expectRefused = (res: request.Response): void => {
  expect(res.status).toBe(HTTP.BAD_REQUEST)
  expect(res.body).toEqual({ error: URL_CREDENTIALS_REFUSED_MESSAGE })
  // No page, so no client that could connect
  expect(res.text).not.toContain('webssh2-config')
  expect(res.headers['set-cookie']).toBeUndefined()
}

describe('credentials in the query string of a page route', () => {
  it.each(PAGE_ROUTES)('GET %s with host, username and password is refused', async (path) => {
    expectRefused(await request(buildApp()).get(`${path}?${LOGIN_LINK}`))
  })

  it.each([
    ['password', TEST_PASSWORD],
    ['privateKey', TEST_PRIVATE_KEY],
    ['passphrase', TEST_PASSPHRASE],
    ['password', '']
  ])('refuses %s=%s on its own', async (name, value) => {
    expectRefused(await request(buildApp()).get(`/ssh/?${query({ [name]: value })}`))
  })

  it('refuses a percent-encoded parameter name, as the browser would decode it', async () => {
    expectRefused(await request(buildApp()).get(`/ssh/?host=${TEST_SSH.HOST}&pass%77ord=x`))
  })

  it('is refused even with the POST origin check on (a GET carries no Origin)', async () => {
    const app = buildApp(['https://portal.example.com'])
    expectRefused(
      await request(app)
        .get(`/ssh/?${LOGIN_LINK}`)
        .set({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' })
    )
  })

  it('refuses the raw client page under the static assets too', async () => {
    const secret: string = TEST_SESSION_SECRET_VALID
    const config = createDefaultConfig(secret)
    if (config.telnet !== undefined) {
      config.telnet.enabled = true
    }
    const { app } = createAppAsync(config)
    for (const prefix of ['/ssh/assets', '/telnet/assets']) {
      const page = `${prefix}/${DEFAULTS.CLIENT_FILE}`
      expectRefused(await request(app).get(`${page}?${LOGIN_LINK}`))
      expect((await request(app).get(page)).status).toBe(HTTP.OK)
    }
  })

  it('refuses before Basic Auth credentials are stored', async () => {
    const res = await request(buildApp())
      .get(`/ssh/host/${TEST_SSH.HOST}?password=x`)
      .auth(TEST_USERNAME, TEST_PASSWORD)
    expectRefused(res)
  })

  it('still serves links without credentials, Basic Auth logins and credential POSTs', async () => {
    const app = buildApp()
    const link = await request(app).get(`/ssh/host/${TEST_SSH.HOST}?${query({ username: TEST_USERNAME, port: '22' })}`)
      .auth(TEST_USERNAME, TEST_PASSWORD)
    expect(link.status).toBe(HTTP.OK)
    expect(link.text).toContain('webssh2-config')

    const plain = await request(app).get(`/ssh/?${query({ host: TEST_SSH.HOST, username: TEST_USERNAME })}`)
    expect(plain.status).toBe(HTTP.OK)

    const posted = await request(app)
      .post(`/ssh/host/${TEST_SSH.HOST}`)
      .type('form')
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD })
    expect(posted.status).toBe(HTTP.OK)
  })
})
