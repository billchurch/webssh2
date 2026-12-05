// tests/integration/session-flood-keeps-logins.vitest.ts
// Requests without a cookie fill only the provisional session pool: a
// flood of them never evicts a session whose SSH login has succeeded.

import { describe, expect, it } from 'vitest'
import request from 'supertest'
import type { SessionData } from 'express-session'
import { createAppAsync } from '../../app/app.js'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { SESSION_LOGIN_VERIFIED_KEY } from '../../app/middleware/session-store-policy.js'
import { TEST_PASSWORD, TEST_SESSION_SECRET_VALID, TEST_SSH, TEST_USERNAME } from '../test-constants.js'

const PROVISIONAL_LIMIT = 20
const FLOOD = 5 * PROVISIONAL_LIMIT
const VICTIM = 'established-victim'

const storeSession = (store: EphemeralSessionStore, id: string, data: SessionData): Promise<void> =>
  new Promise((resolve, reject) => {
    store.set(id, data, (error) => {
      if (error === undefined || error === null) {
        resolve()
      } else {
        reject(error)
      }
    })
  })

const readSession = (store: EphemeralSessionStore, id: string): Promise<SessionData | null | undefined> =>
  new Promise((resolve) => {
    store.get(id, (_error, data) => {
      resolve(data)
    })
  })

const startApp = async (): Promise<{ app: ReturnType<typeof createAppAsync>['app']; store: EphemeralSessionStore }> => {
  const store = new EphemeralSessionStore({
    cleanupIntervalMs: 0,
    limits: { maxProvisionalSessions: PROVISIONAL_LIMIT }
  })
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.host = TEST_SSH.HOST
  const app = createAppAsync(config, { sessionStore: store }).app
  await storeSession(store, VICTIM, {
    cookie: { originalMaxAge: 3_600_000, expires: new Date(Date.now() + 3_600_000) },
    [SESSION_LOGIN_VERIFIED_KEY]: true
  } as unknown as SessionData)
  return { app, store }
}

describe('session flood', () => {
  it('stores nothing for requests without credentials', async () => {
    const { app, store } = await startApp()
    for (let i = 0; i < FLOOD; i++) {
      await request(app).get('/ssh/').query({ header: `x${String(i)}` })
    }

    expect(store.stats().provisional.count).toBe(0)
    expect(await readSession(store, VICTIM)).toBeDefined()
  }, 30_000)

  it('evicts only provisional sessions when credentials are sent without a cookie', async () => {
    const { app, store } = await startApp()
    for (let i = 0; i < FLOOD; i++) {
      await request(app).get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD)
    }

    // The flood did fill its pool to the cap
    expect(store.stats().provisional.count).toBe(PROVISIONAL_LIMIT)
    expect(await readSession(store, VICTIM)).toBeDefined()
    expect(store.stats().established.count).toBe(1)
  }, 30_000)
})
