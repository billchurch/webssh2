// tests/unit/socket/socket-session-write.vitest.ts
// writeSocketSession on sessions loaded by the real session middleware and
// ephemeral store, the way app/io.ts loads them for a socket.

import { describe, expect, it, vi } from 'vitest'
import type { IncomingMessage } from 'node:http'
import express from 'express'
import request from 'supertest'
import type { SessionData } from 'express-session'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../../app/middleware/session.middleware.js'
import { EphemeralSessionStore } from '../../../app/middleware/ephemeral-session-store.js'
import {
  writeSocketSession,
  type SocketSessionRequest,
  type SocketSessionWriteStage
} from '../../../app/socket/adapters/socket-session-write.js'
import { DEFAULTS } from '../../../app/constants/index.js'
import { TEST_SESSION_SECRET_VALID, TEST_USERNAME } from '../../test-constants.js'

type SessionMiddleware = ReturnType<typeof createSessionMiddleware>

const setup = (): { store: EphemeralSessionStore; middleware: SessionMiddleware } => {
  const secret: string = TEST_SESSION_SECRET_VALID
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  return { store, middleware: createSessionMiddleware(createDefaultConfig(secret), store) }
}

// Store a session through an HTTP request and return its cookie
const seedCookie = async (middleware: SessionMiddleware): Promise<string> => {
  const app = express()
  app.use(middleware)
  app.get('/seed', (req, res) => {
    req.session.usedBasicAuth = true
    req.session.sshCredentials = { username: TEST_USERNAME }
    res.sendStatus(204)
  })
  const res = await request(app).get('/seed').expect(204)
  const header = res.headers['set-cookie'] as string[] | string | undefined
  const cookie = (header === undefined ? [] : [header].flat()).find((c) =>
    c.startsWith(`${DEFAULTS.SESSION_COOKIE_NAME}=`)
  )
  return (cookie ?? '').split(';')[0] ?? ''
}

// Load a session the way app/io.ts does for a socket handshake
const loadSocketRequest = (
  middleware: SessionMiddleware,
  cookie: string
): Promise<SocketSessionRequest> => {
  const req = { headers: { cookie }, url: '/ssh/socket.io/' } as unknown as IncomingMessage
  return new Promise((resolve, reject) => {
    middleware(
      req as Parameters<SessionMiddleware>[0],
      {} as Parameters<SessionMiddleware>[1],
      (error?: unknown) => {
        if (error !== undefined && error !== null) {
          reject(error instanceof Error ? error : new Error('unexpected error'))
          return
        }
        resolve(req as unknown as SocketSessionRequest)
      }
    )
  })
}

const stored = (store: EphemeralSessionStore): Promise<SessionData[]> =>
  new Promise((resolve) => {
    store.all((_error, sessions) => {
      resolve(Array.isArray(sessions) ? sessions : [])
    })
  })

const markFailed = (session: Record<string, unknown>): void => {
  session['authFailed'] = true
}

describe('writeSocketSession', () => {
  it('applies the change to the socket session at once and persists it', async () => {
    const { store, middleware } = setup()
    const req = await loadSocketRequest(middleware, await seedCookie(middleware))
    const onError = vi.fn()

    const pending = writeSocketSession(req, markFailed, { onError })
    expect(req.session?.['authFailed']).toBe(true)
    await pending

    expect(onError).not.toHaveBeenCalled()
    const [session] = await stored(store)
    expect(session?.authFailed).toBe(true)
    expect(session?.usedBasicAuth).toBe(true)
  })

  it('reports a session absent from the store as missing and stores nothing', async () => {
    const { store, middleware } = setup()
    // No cookie: a fresh session that was never stored
    const req = await loadSocketRequest(middleware, '')
    const onError = vi.fn()

    await writeSocketSession(req, markFailed, { onError })

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0]).toBe('missing' satisfies SocketSessionWriteStage)
    expect(await stored(store)).toEqual([])
  })

  it('does not recreate a session destroyed while the socket was open', async () => {
    const { store, middleware } = setup()
    const cookie = await seedCookie(middleware)
    const req = await loadSocketRequest(middleware, cookie)
    store.clear()
    const onError = vi.fn()

    await writeSocketSession(req, markFailed, { onError })

    expect(onError.mock.calls[0]?.[0]).toBe('missing')
    expect(await stored(store)).toEqual([])
  })

  it('reports a store read failure and does not save', async () => {
    const { store, middleware } = setup()
    const req = await loadSocketRequest(middleware, await seedCookie(middleware))
    vi.spyOn(store, 'get').mockImplementation((_sid, callback) => {
      callback(new Error('store down'))
    })
    const setSpy = vi.spyOn(store, 'set')
    const onError = vi.fn()

    await writeSocketSession(req, markFailed, { onError })

    expect(onError).toHaveBeenCalledWith('reload', expect.any(Error))
    expect(setSpy).not.toHaveBeenCalled()
  })

  it('reports a store save failure and resolves', async () => {
    const { store, middleware } = setup()
    const req = await loadSocketRequest(middleware, await seedCookie(middleware))
    vi.spyOn(store, 'set').mockImplementation((_sid, _data, callback) => {
      callback?.(new Error('store full'))
    })
    const onError = vi.fn()

    await expect(writeSocketSession(req, markFailed, { onError })).resolves.toBeUndefined()

    expect(onError).toHaveBeenCalledWith('save', expect.objectContaining({ message: 'store full' }))
  })

  it('never rejects when the error reporter throws', async () => {
    const { store, middleware } = setup()
    const req = await loadSocketRequest(middleware, await seedCookie(middleware))
    vi.spyOn(store, 'set').mockImplementation((_sid, _data, callback) => {
      callback?.(new Error('store full'))
    })

    await expect(
      writeSocketSession(req, markFailed, {
        onError: () => {
          throw new Error('reporter broke')
        }
      })
    ).resolves.toBeUndefined()
  })

  it('persists writes in the order they were made', async () => {
    const { store, middleware } = setup()
    const req = await loadSocketRequest(middleware, await seedCookie(middleware))
    const onError = vi.fn()

    const first = writeSocketSession(req, markFailed, { onError })
    const second = writeSocketSession(
      req,
      (session) => {
        Reflect.deleteProperty(session, 'authFailed')
      },
      { onError }
    )
    await Promise.all([first, second])

    expect(onError).not.toHaveBeenCalled()
    const [session] = await stored(store)
    expect(session !== undefined && 'authFailed' in session).toBe(false)
    expect(req.session !== undefined && 'authFailed' in req.session).toBe(false)
  })

  it('reports a throwing change as mutate and does not persist it', async () => {
    const { store, middleware } = setup()
    const req = await loadSocketRequest(middleware, await seedCookie(middleware))
    const setSpy = vi.spyOn(store, 'set')
    const onError = vi.fn()

    const write = (): Promise<void> =>
      writeSocketSession(
        req,
        () => {
          throw new Error('bad change')
        },
        { onError }
      )

    expect(write).not.toThrow()
    await write()
    expect(onError).toHaveBeenCalledWith('mutate', expect.any(Error))
    expect(setSpy).not.toHaveBeenCalled()
  })

  it('does nothing without a session', async () => {
    const onError = vi.fn()
    const mutate = vi.fn()

    await writeSocketSession({}, mutate, { onError })

    expect(mutate).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })
})
