import { describe, expect, it, vi } from 'vitest'
import { createResourceBudgets } from '../../../app/services/resource-budget.js'
import { ServiceSocketControl } from '../../../app/socket/adapters/service-socket-control.js'
import { attachShellInput } from '../../../app/socket/adapters/service-socket-terminal.js'
import {
  createAdapterSharedState,
  type AdapterContext,
  type SSH2Stream
} from '../../../app/socket/adapters/service-socket-shared.js'
import type { Services } from '../../../app/services/interfaces.js'
import type { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import type { ClientToServerEvents, InterServerEvents, ServerToClientEvents, SocketData } from '../../../app/types/contracts/v1/socket.js'
import type { Socket } from 'socket.io'
import { createStructuredLoggerStub, type StructuredLoggerStub } from '../../test-utils.js'
import { TEST_OPERATOR_PASSWORD, TEST_PASSWORDS } from '../../test-constants.js'

interface MinimalSocket extends Partial<Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>> {
  id: string
}

function createContext(
  options?: { allowReplay?: boolean }
): { control: ServiceSocketControl; logger: StructuredLoggerStub; context: AdapterContext } {
  const state = createAdapterSharedState()
  state.sessionId = 'session-log' as never
  state.connectionId = 'conn-log'

  const logger = createStructuredLoggerStub()
  const socket: MinimalSocket = {
    id: 'socket-1',
    emit: vi.fn()
  }

  const context: AdapterContext = {
    socket: socket as Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>,
    config: {
      options: {
        allowReplay: options?.allowReplay ?? true,
        allowReauth: true,
        allowReconnect: true,
        autoLog: false
      }
    } as AdapterContext['config'],
    services: {
      budgets: createResourceBudgets({}),
      terminal: {
        destroy: vi.fn()
      }
    } as unknown as Services,
    authPipeline: {} as UnifiedAuthPipeline,
    state,
    protocol: 'ssh',
    debug: vi.fn(),
    logger
  }

  const control = new ServiceSocketControl(context)
  return { control, logger, context }
}

describe('ServiceSocketControl logging', () => {

  it('logs credential replay success', () => {
    const { control, logger, context } = createContext({ allowReplay: true })
    context.state.replayCredential = {
      kind: 'password',
      connectionId: 'conn-log',
      password: TEST_PASSWORDS.secret
    }
    const stream = { write: vi.fn(), writableLength: 0 } as unknown as SSH2Stream
    context.state.shellStream = stream
    attachShellInput(context, stream, () => 0)
    context.state.shellConnectionId = 'conn-log'

    control.handleControl('replayCredentials')

    const entry = logger.entries.find(item => item.entry.event === 'credential_replay')
    expect(entry).toBeDefined()
    expect(entry?.entry.context?.status).toBe('success')
    expect(entry?.entry.data).toMatchObject({ allowReplay: true })
  })

  it('refuses server-configured credentials with a warning that names no secret', () => {
    const { control, logger, context } = createContext({ allowReplay: true })
    const write = vi.fn()
    context.state.replayCredential = { kind: 'server-credentials', connectionId: 'conn-log' }
    context.state.shellStream = { write } as unknown as AdapterContext['state']['shellStream']
    context.state.shellConnectionId = 'conn-log'

    control.handleControl('replayCredentials')

    expect(write).not.toHaveBeenCalled()
    expect(context.socket.emit).toHaveBeenCalledWith(
      'ssherror',
      'Credential replay not available for server-provided credentials'
    )
    const entry = logger.entries.find(item => item.entry.event === 'credential_replay_refused')
    expect(entry?.level).toBe('warn')
    expect(entry?.entry.context?.status).toBe('failure')
    expect(entry?.entry.data).toMatchObject({ credential_source: 'config' })
    expect(JSON.stringify(logger.entries)).not.toContain(TEST_OPERATOR_PASSWORD)
  })

  it('does not send a password stored for an earlier connection', () => {
    const { control, context } = createContext({ allowReplay: true })
    const write = vi.fn()
    context.state.replayCredential = {
      kind: 'password',
      connectionId: 'conn-earlier',
      password: TEST_PASSWORDS.secret
    }
    context.state.shellStream = { write } as unknown as AdapterContext['state']['shellStream']
    context.state.shellConnectionId = 'conn-log'

    control.handleControl('replayCredentials')

    expect(write).not.toHaveBeenCalled()
    expect(context.socket.emit).toHaveBeenCalledWith('ssherror', 'No stored password available')
  })

  it('does not type the password into a shell from an earlier connection', () => {
    const { control, context } = createContext({ allowReplay: true })
    const write = vi.fn()
    context.state.replayCredential = {
      kind: 'password',
      connectionId: 'conn-log',
      password: TEST_PASSWORDS.secret
    }
    context.state.shellStream = { write } as unknown as AdapterContext['state']['shellStream']
    context.state.shellConnectionId = 'conn-earlier'

    control.handleControl('replayCredentials')

    expect(write).not.toHaveBeenCalled()
    expect(context.socket.emit).toHaveBeenCalledWith('ssherror', 'No active shell')
  })

  it('logs credential replay denial when disallowed', () => {
    const { control, logger } = createContext({ allowReplay: false })

    control.handleControl('replayCredentials')

    const entry = logger.entries.find(item => item.entry.event === 'credential_replay')
    expect(entry).toBeDefined()
    expect(entry?.level).toBe('warn')
    expect(entry?.entry.context?.status).toBe('failure')
    expect(entry?.entry.context?.reason).toContain('not permitted')
  })
})

describe('ServiceSocketControl disconnect', () => {
  it('releases the auth session of this socket only', () => {
    const { control, context } = createContext()
    const revokeSession = vi.fn(() => Promise.resolve({ ok: true, value: undefined }))
    const deleteSession = vi.fn()
    context.services = {
      ...context.services,
      ssh: { disconnect: vi.fn(() => Promise.resolve()) },
      auth: { revokeSession },
      session: { delete: deleteSession }
    } as unknown as Services

    context.state.replayCredential = {
      kind: 'password',
      connectionId: 'conn-log',
      password: TEST_PASSWORDS.secret
    }

    control.handleDisconnect()

    expect(context.state.replayCredential).toBeNull()
    expect(revokeSession).toHaveBeenCalledTimes(1)
    expect(revokeSession).toHaveBeenCalledWith('session-log')
    expect(deleteSession).toHaveBeenCalledWith('session-log')
    expect(context.state.sessionId).toBeNull()
  })
})
