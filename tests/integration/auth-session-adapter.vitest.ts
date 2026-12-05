// tests/integration/auth-session-adapter.vitest.ts
// The auth session adapter through the real session middleware and store:
// the HTTP routes write the slice the way the store keeps it, /reauth and
// /force-reconnect clear what they should, and a Basic Auth request that
// loaded the session before a socket-side failure write can't save its
// stale copy over it (#662).

import { describe, expect, it, vi } from 'vitest'
import express, { type Request } from 'express'
import request from 'supertest'
import type { SessionData } from 'express-session'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { createBodyParserMiddleware } from '../../app/middleware/body-parser.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { createRoutesV2 } from '../../app/routes/routes-v2.js'
import { applyAuthEvent, readAuthState } from '../../app/auth/auth-session-adapter.js'
import {
  SESSION_LOGIN_CLIENT_KEY,
  SESSION_LOGIN_VERIFIED_KEY
} from '../../app/middleware/session-store-policy.js'
import { DEFAULTS } from '../../app/constants/index.js'
import type { Config } from '../../app/types/config.js'
import {
  TEST_NETWORK,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const HOST_PATH = `/ssh/host/${TEST_SSH.HOST}`
const OTHER_KEY = 'unrelated'

type StoredSession = SessionData & Record<string, unknown>

interface Harness {
  readonly config: Config
  readonly store: EphemeralSessionStore
  readonly app: express.Express
  readonly agent: ReturnType<typeof request.agent>
}

const startHarness = (): Harness => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.host = TEST_SSH.HOST
  config.ssh.port = TEST_SSH.PORT
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })

  const app = express()
  app.use(createSessionMiddleware(config, store))
  app.use(createBodyParserMiddleware())
  // Keys outside the auth slice, as other parts of the server store them
  app.get('/test/extras', (req, res) => {
    const session = (req as Request & { session: Record<string, unknown> }).session
    session['envVars'] = { FOO: 'bar' }
    Reflect.set(session, SESSION_LOGIN_VERIFIED_KEY, true)
    Reflect.set(session, SESSION_LOGIN_CLIENT_KEY, TEST_NETWORK.LOOPBACK_IP)
    Reflect.set(session, OTHER_KEY, 'kept')
    res.sendStatus(204)
  })
  app.use('/ssh', createRoutesV2(config))

  return { config, store, app, agent: request.agent(app) }
}

const storedSession = (store: EphemeralSessionStore): Promise<StoredSession> =>
  new Promise((resolve, reject) => {
    store.all((error, sessions) => {
      const list = (Array.isArray(sessions) ? sessions : []) as StoredSession[]
      const only = list[0]
      if ((error !== undefined && error !== null) || list.length !== 1 || only === undefined) {
        reject(new Error(`expected one stored session, found ${list.length}`))
        return
      }
      resolve(only)
    })
  })

const basicLogin = (h: Harness): request.Test =>
  h.agent.get(HOST_PATH).auth(TEST_USERNAME, TEST_PASSWORD)

describe('auth session adapter: HTTP writes', () => {
  it('stores a Basic Auth login as a login the socket resolves', async () => {
    const h = startHarness()
    await basicLogin(h).expect(200)

    const stored = await storedSession(h.store)
    expect(stored['usedBasicAuth']).toBe(true)
    expect(stored['sshCredentials']).toMatchObject({
      username: TEST_USERNAME,
      password: TEST_PASSWORD,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT
    })
    expect(readAuthState(stored, h.config).login).toMatchObject({
      method: 'basicAuth',
      source: 'client',
      target: { host: TEST_SSH.HOST, port: TEST_SSH.PORT }
    })
  })

  it('stores a POST login with its target', async () => {
    const h = startHarness()
    await h.agent
      .post(HOST_PATH)
      .send({ username: TEST_USERNAME, password: TEST_PASSWORD })
      .expect(200)

    const stored = await storedSession(h.store)
    expect(stored).toMatchObject({
      authMethod: 'POST',
      usedBasicAuth: false,
      sshHost: TEST_SSH.HOST,
      sshPort: TEST_SSH.PORT
    })
    expect(readAuthState(stored, h.config).login?.method).toBe('post')
  })

  it('/reauth clears the auth slice, the env vars and the login markers, and nothing else', async () => {
    const h = startHarness()
    await basicLogin(h).expect(200)
    await h.agent.get('/test/extras').expect(204)

    await h.agent.get('/ssh/reauth').expect(302)

    const stored = await storedSession(h.store)
    for (const key of ['sshCredentials', 'usedBasicAuth', 'authMethod', 'authFailed', 'envVars']) {
      expect(stored).not.toHaveProperty(key)
    }
    expect(stored).toHaveProperty(OTHER_KEY, 'kept')
    // Logged out: the session goes back to the provisional pool
    expect(stored).not.toHaveProperty(SESSION_LOGIN_VERIFIED_KEY)
    expect(stored).not.toHaveProperty(SESSION_LOGIN_CLIENT_KEY)
    expect(h.store.stats().established.count).toBe(0)
  })

  it('an anonymous /force-reconnect stores no session and sets no cookie', async () => {
    const h = startHarness()
    const app = h.app

    const responses = await Promise.all(
      [1, 2, 3].map(() => request(app).get('/ssh/force-reconnect').expect(401))
    )
    for (const res of responses) {
      expect(res.headers['set-cookie']).toBeUndefined()
    }
    expect(h.store.stats().provisional.count).toBe(0)
    expect(h.store.stats().established.count).toBe(0)
  })

  it('/force-reconnect drops the login but keeps a recorded failure', async () => {
    const h = startHarness()
    const sid = sessionIdOf(await basicLogin(h).expect(200))
    await writeToStore(h.store, sid, (data) => {
      applyAuthEvent(data, { type: 'authFailed' }, h.config)
    })
    // Stands in for a stored login next to the failure (a POST after it)
    await writeToStore(h.store, sid, (data) => {
      data['sshCredentials'] = { username: TEST_USERNAME, password: TEST_PASSWORD, host: TEST_SSH.HOST }
      data['authMethod'] = 'POST'
    })

    await h.agent.get('/ssh/force-reconnect').expect(401)

    const state = readAuthState(await storedSession(h.store), h.config)
    expect(state).toEqual({ login: null, failed: true })
  })
})

describe('auth session adapter: a socket write during a Basic Auth request', () => {
  it('a request that loaded the session before an SSH login failed does not bring the credentials back', async () => {
    const h = startHarness()
    const sid = sessionIdOf(await basicLogin(h).expect(200))

    // The next request loads the session; before express-session hands it
    // over, a socket's failed login lands in the store. The request now
    // holds the copy from before the failure.
    const realGet = h.store.get.bind(h.store)
    vi.spyOn(h.store, 'get').mockImplementationOnce((id, callback) => {
      realGet(id, (error, stale) => {
        void writeToStore(h.store, sid, (data) => {
          applyAuthEvent(data, { type: 'authFailed' }, h.config)
        }).then(() => {
          callback(error, stale)
        })
      })
    })

    // The browser resends its cached Basic Auth header
    await basicLogin(h).expect(401)

    // The failure stopped the credentials from being stored again, and this
    // request used it up, so the next login can be tried
    const stored = await storedSession(h.store)
    expect(stored).not.toHaveProperty('sshCredentials')
    expect(stored).not.toHaveProperty('authFailed')
    expect(stored['usedBasicAuth']).toBe(false)
  })

  it('a request that loaded the session before a socket login succeeded keeps its own credentials', async () => {
    const h = startHarness()
    const sid = sessionIdOf(await basicLogin(h).expect(200))
    await writeToStore(h.store, sid, (data) => {
      applyAuthEvent(data, { type: 'authFailed' }, h.config)
    })

    // A manual socket login succeeds while the next request is loading
    const realGet = h.store.get.bind(h.store)
    vi.spyOn(h.store, 'get').mockImplementationOnce((id, callback) => {
      realGet(id, (error, stale) => {
        void writeToStore(h.store, sid, (data) => {
          applyAuthEvent(data, { type: 'authSucceeded' }, h.config)
        }).then(() => {
          callback(error, stale)
        })
      })
    })

    // Its stale copy still says failed; the store no longer does, so the
    // Basic Auth credentials are stored again
    await basicLogin(h).expect(200)
    const stored = await storedSession(h.store)
    expect(stored).not.toHaveProperty('authFailed')
    expect(stored['sshCredentials']).toMatchObject({ username: TEST_USERNAME })
  })
})

/** The session id from the signed session cookie a response set */
describe('auth session adapter: the store fails during a Basic Auth request', () => {
  it('answers 500 and stores nothing when the session cannot be reloaded', async () => {
    const h = startHarness()
    const sid = sessionIdOf(await basicLogin(h).expect(200))
    await writeToStore(h.store, sid, (data) => {
      applyAuthEvent(data, { type: 'authFailed' }, h.config)
    })

    // express-session's own load succeeds; the middleware's reload fails
    const realGet = h.store.get.bind(h.store)
    let calls = 0
    vi.spyOn(h.store, 'get').mockImplementation((id, callback) => {
      calls += 1
      if (calls === 2) {
        callback(new Error('store unavailable'))
        return
      }
      realGet(id, callback)
    })

    await basicLogin(h).expect(500)
    const stored = await storedSession(h.store)
    expect(stored).not.toHaveProperty('sshCredentials')
    expect(stored['authFailed']).toBe(true)
  })

  it('a GET /ssh/host whose target write cannot reload answers 500 and saves no stale copy', async () => {
    const h = startHarness()
    const sid = sessionIdOf(await basicLogin(h).expect(200))
    const setSpy = vi.spyOn(h.store, 'set')

    // The request's load and the middleware's reload succeed; the route's
    // reload before writing the target fails
    const realGet = h.store.get.bind(h.store)
    let calls = 0
    vi.spyOn(h.store, 'get').mockImplementation((id, callback) => {
      calls += 1
      if (calls === 3) {
        callback(new Error('store unavailable'))
        return
      }
      realGet(id, callback)
    })

    await basicLogin(h).expect(500)
    // Only the middleware's save of the same login reached the store
    expect(setSpy.mock.calls.every(([id]) => id === sid)).toBe(true)
    expect(setSpy).toHaveBeenCalledTimes(1)
    expect((await storedSession(h.store))['sshCredentials']).toMatchObject({ username: TEST_USERNAME })
  })
})

function sessionIdOf(res: request.Response): string {
  const header = res.headers['set-cookie'] as string[] | string | undefined
  const cookies = header === undefined ? [] : [header].flat()
  const cookie = cookies.find((c) => c.startsWith(`${DEFAULTS.SESSION_COOKIE_NAME}=`))
  const value = cookie?.split(';')[0]?.slice(DEFAULTS.SESSION_COOKIE_NAME.length + 1)
  // Signed by express-session as "s:<id>.<signature>"
  const id = value === undefined ? undefined : /^s:([^.]+)\./.exec(decodeURIComponent(value))?.[1]
  if (id === undefined) {
    throw new Error('expected a signed session cookie')
  }
  return id
}

function writeToStore(
  store: EphemeralSessionStore,
  sid: string,
  change: (data: StoredSession) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    store.get(sid, (error, data) => {
      if ((error !== undefined && error !== null) || data === undefined || data === null) {
        reject(new Error('expected the session in the store'))
        return
      }
      const copy = structuredClone(data) as StoredSession
      change(copy)
      store.set(sid, copy, () => {
        resolve()
      })
    })
  })
}
