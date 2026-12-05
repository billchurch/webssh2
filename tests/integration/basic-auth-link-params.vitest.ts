// tests/integration/basic-auth-link-params.vitest.ts
// A page that logs in by itself (Basic Auth, or server-configured
// credentials) takes `env` and `header` from its query string only when
// the browser says the request came from the gateway's own pages or from
// the user (Sec-Fetch-Site same-origin or none). Without Sec-Fetch-Site
// (a browser on a plain-HTTP host name sends none on a cross-site link, nor
// does a non-browser client) they are ignored too. A link on another site
// still logs in, without them.

import { describe, it, expect, vi } from 'vitest'
import express, { type Request, type Response } from 'express'
import session from 'express-session'
import request from 'supertest'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { TEST_PASSWORD, TEST_SESSION_SECRET_VALID, TEST_SSH, TEST_USERNAME } from '../test-constants.js'

// Report what the page would be rendered with
vi.mock('../../app/connectionHandler.js', () => ({
  default: (req: Request, res: Response, opts?: { headerOverride?: { text?: string } }): void => {
    const stored = req.session as unknown as {
      envVars?: Record<string, string>
      sshCredentials?: unknown
    }
    res.status(200).json({
      envVars: stored.envVars ?? null,
      // The header override is passed to the page for this request only
      header: opts?.headerOverride?.text ?? null,
      loggedIn: stored.sshCredentials !== undefined
    })
  },
  setHandlerThemingConfig: vi.fn()
}))

const { createRoutesV2 } = await import('../../app/routes/routes-v2.js')

const ATTACK_QUERY = { env: 'LAB_VAR:attacker_value', header: 'Re-enter password elsewhere' }

interface Probe {
  envVars: Record<string, string> | null
  header: string | null
  loggedIn: boolean
}

function buildApp(): express.Express {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  const app = express()
  app.use(session({ secret: TEST_SESSION_SECRET_VALID, resave: false, saveUninitialized: true }))
  app.use('/ssh', createRoutesV2(config))
  return app
}

const visit = async (headers: Record<string, string>): Promise<Probe> => {
  const res = await request(buildApp())
    .get(`/ssh/host/${TEST_SSH.HOST}`)
    .query(ATTACK_QUERY)
    .set(headers)
    .auth(TEST_USERNAME, TEST_PASSWORD)
  expect(res.status).toBe(200)
  return res.body as Probe
}

describe('env and header in the query of a page that logs in by itself', () => {
  it.each([
    ['a link on another site', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }],
    ['a page on a sibling host', { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate' }],
    ['an Origin without Sec-Fetch-Site', { Origin: 'https://evil.example' }],
    ['a cross-site link to a plain-HTTP host name (no Sec-Fetch-Site)', { Referer: 'http://evil.example/' }],
    ['a non-browser client', {}]
  ])('are ignored for %s, and the login still works', async (_label, headers) => {
    const probe = await visit(headers)
    expect(probe.loggedIn).toBe(true)
    expect(probe.envVars).toBeNull()
    expect(probe.header).toBeNull()
  })

  it.each([
    ['a link on the gateway page', { 'Sec-Fetch-Site': 'same-origin' }],
    ['a typed URL or bookmark', { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' }]
  ])('are applied for %s', async (_label, headers) => {
    const probe = await visit(headers)
    expect(probe.loggedIn).toBe(true)
    expect(probe.envVars).toEqual({ LAB_VAR: 'attacker_value' })
    expect(probe.header).toBe(ATTACK_QUERY.header)
  })
})
