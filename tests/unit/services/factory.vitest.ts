/**
 * Unit tests for createServices, the factory app.ts calls once at startup
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createServices } from '../../../app/services/factory.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { SessionStore } from '../../../app/state/store.js'
import { AuthServiceImpl } from '../../../app/services/auth/auth-service.js'
import { SSHServiceImpl } from '../../../app/services/ssh/ssh-service.js'
import { TerminalServiceImpl } from '../../../app/services/terminal/terminal-service.js'
import { SessionServiceImpl } from '../../../app/services/session/session-service.js'
import { TelnetServiceImpl } from '../../../app/services/telnet/telnet-service.js'
import { createSessionId } from '../../../app/types/branded.js'
import type { Config } from '../../../app/types/config.js'
import type { Logger } from '../../../app/services/interfaces.js'
import { TEST_SECRET } from '../../test-constants.js'

// Wrap each service class in a spy that still builds the real service, so the
// tests can count how many of each createServices builds.
const { spyOnClass } = vi.hoisted(() => ({
  spyOnClass: async (
    importOriginal: <M>() => Promise<M>,
    className: string
  ): Promise<Record<string, unknown>> => {
    const mod = await importOriginal<Record<string, new (...args: unknown[]) => unknown>>()
    const Original = Reflect.get(mod, className)
    return {
      ...mod,
      [className]: vi.fn(function (...args: unknown[]) {
        return new Original(...args)
      })
    }
  }
}))

vi.mock('../../../app/services/auth/auth-service.js', (importOriginal) =>
  spyOnClass(importOriginal, 'AuthServiceImpl'))
vi.mock('../../../app/services/ssh/ssh-service.js', (importOriginal) =>
  spyOnClass(importOriginal, 'SSHServiceImpl'))
vi.mock('../../../app/services/terminal/terminal-service.js', (importOriginal) =>
  spyOnClass(importOriginal, 'TerminalServiceImpl'))
vi.mock('../../../app/services/session/session-service.js', (importOriginal) =>
  spyOnClass(importOriginal, 'SessionServiceImpl'))
vi.mock('../../../app/services/telnet/telnet-service.js', (importOriginal) =>
  spyOnClass(importOriginal, 'TelnetServiceImpl'))

const aConfig = (overrides: Partial<Config> = {}): Config => ({
  ...createCompleteDefaultConfig(TEST_SECRET),
  ...overrides
})

const aTelnetConfig = (): Config => {
  const base = aConfig()
  return { ...base, telnet: { ...base.telnet, enabled: true } as Config['telnet'] }
}

const aLogger = (): Logger => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn()
})

describe('createServices', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('builds each service once', () => {
    const { services } = createServices(aConfig())

    expect(AuthServiceImpl).toHaveBeenCalledTimes(1)
    expect(SSHServiceImpl).toHaveBeenCalledTimes(1)
    expect(TerminalServiceImpl).toHaveBeenCalledTimes(1)
    expect(SessionServiceImpl).toHaveBeenCalledTimes(1)
    expect(services.auth).toBeDefined()
    expect(services.ssh).toBeDefined()
    expect(services.terminal).toBeDefined()
    expect(services.session).toBeDefined()
    expect(services.sftp).toBeDefined()
  })

  it('leaves telnet out unless it is enabled', () => {
    const { services } = createServices(aConfig())

    expect(services.telnet).toBeUndefined()
    expect(TelnetServiceImpl).not.toHaveBeenCalled()
  })

  it('builds the telnet service once when telnet is enabled', () => {
    const { services } = createServices(aTelnetConfig())

    expect(services.telnet).toBeDefined()
    expect(TelnetServiceImpl).toHaveBeenCalledTimes(1)
  })

  it('gives every service the same store and logger', () => {
    const store = new SessionStore()
    const logger = aLogger()

    const handle = createServices(aConfig(), { store, logger })

    expect(handle.store).toBe(store)
    for (const ServiceClass of [AuthServiceImpl, SSHServiceImpl, TerminalServiceImpl, SessionServiceImpl]) {
      const [deps, serviceStore] = vi.mocked(ServiceClass).mock.calls[0] as unknown[]
      expect((deps as { logger: Logger }).logger).toBe(logger)
      expect(serviceStore).toBe(store)
    }
  })

  it('builds its own store when none is given', () => {
    const handle = createServices(aConfig())

    expect(handle.store).toBeInstanceOf(SessionStore)
    const [, serviceStore] = vi.mocked(AuthServiceImpl).mock.calls[0] as unknown[]
    expect(serviceStore).toBe(handle.store)
  })

  it('returns fresh services and a fresh store on each call', () => {
    const first = createServices(aConfig())
    const second = createServices(aConfig())

    expect(second.store).not.toBe(first.store)
    expect(second.services.ssh).not.toBe(first.services.ssh)
  })

  it('dispose clears the store it built the services on', () => {
    const store = new SessionStore()
    const { dispose } = createServices(aConfig(), { store })
    store.createSession(createSessionId('session-1'))
    expect(store.getSessionIds()).toHaveLength(1)

    dispose()

    expect(store.getSessionIds()).toHaveLength(0)
  })
})
