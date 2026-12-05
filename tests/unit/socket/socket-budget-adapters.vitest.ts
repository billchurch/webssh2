// tests/unit/socket/socket-budget-adapters.vitest.ts
// The per-socket budget as the terminal and authentication adapters apply it

import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  ServiceSocketTerminal,
  attachShellInput
} from '../../../app/socket/adapters/service-socket-terminal.js'
import { ServiceSocketAuthentication } from '../../../app/socket/adapters/service-socket-authentication.js'
import type { ServiceSocketPrompt } from '../../../app/socket/adapters/service-socket-prompt.js'
import { ServiceSocketControl } from '../../../app/socket/adapters/service-socket-control.js'
import {
  createAdapterSharedState,
  type AdapterContext,
  type SSH2Stream
} from '../../../app/socket/adapters/service-socket-shared.js'
import { createCompleteDefaultConfig } from '../../../app/config/default-config.js'
import { SOCKET_EVENTS } from '../../../app/constants/socket-events.js'
import { createSessionId, type SessionId } from '../../../app/types/branded.js'
import type { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import type { Services } from '../../../app/services/interfaces.js'
import type { Config } from '../../../app/types/config.js'
import { createMockServices, createStructuredLoggerStub, createTestLogin } from '../../test-utils.js'
import { TEST_PASSWORD, TEST_SSH, TEST_USERNAME } from '../../test-constants.js'

afterEach(() => {
  vi.useRealTimers()
})

interface FakeSocket {
  id: string
  emit: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  conn: EventEmitter & { transport: { name: string }; writeBuffer: unknown[] }
  request: { session?: undefined }
}

function createContext(configure?: (config: Config) => void): {
  context: AdapterContext
  socket: FakeSocket
  services: Services
} {
  const config = createCompleteDefaultConfig()
  configure?.(config)
  const conn = Object.assign(new EventEmitter(), { transport: { name: 'websocket' }, writeBuffer: [] as unknown[] })
  const socket: FakeSocket = { id: 'socket-1', emit: vi.fn(), disconnect: vi.fn(), conn, request: {} }
  const services = createMockServices() as Services
  const pipeline: Partial<UnifiedAuthPipeline> = {
    getAuthMethod: vi.fn(() => null),
    setManualCredentials: vi.fn()
  }
  const context: AdapterContext = {
    socket: socket as unknown as AdapterContext['socket'],
    config,
    services,
    authPipeline: pipeline as UnifiedAuthPipeline,
    state: createAdapterSharedState(),
    protocol: 'ssh',
    debug: vi.fn(),
    logger: createStructuredLoggerStub()
  }
  return { context, socket, services }
}

function withSession(context: AdapterContext): void {
  context.state.sessionId = createSessionId('session-1')
  context.state.connectionId = 'conn-1'
}

/** A shell stream whose queued input the test sets */
function createShellStream(): SSH2Stream & EventEmitter & { writableLength: number } {
  const stream = Object.assign(new EventEmitter(), {
    write: vi.fn(() => true),
    pause: vi.fn(),
    resume: vi.fn(),
    destroy: vi.fn(),
    setWindow: vi.fn(),
    writableLength: 0
  })
  return stream as unknown as SSH2Stream & EventEmitter & { writableLength: number }
}

const errorsOf = (socket: FakeSocket): unknown[] =>
  socket.emit.mock.calls
    .filter(([event]) => event === SOCKET_EVENTS.SSH_ERROR)
    .map(([, message]): unknown => message)

type ConnectResult = Awaited<ReturnType<Services['ssh']['connect']>>

const connected = (id: string): ConnectResult => ({ ok: true, value: { id } }) as unknown as ConnectResult

const newAuth = (context: AdapterContext): ServiceSocketAuthentication =>
  new ServiceSocketAuthentication(context, {} as ServiceSocketPrompt)

const noop = (): void => undefined

/** A promise the test settles later with `settle` */
function deferred<T>(value: T): { promise: Promise<T>; settle: () => void } {
  let settle = noop
  const promise = new Promise<T>((resolve) => {
    settle = () => {
      resolve(value)
    }
  })
  return { promise, settle }
}

describe('terminal input cap', () => {
  it('writes input while the queue is within the cap', () => {
    const { context, socket } = createContext()
    const stream = createShellStream()
    context.state.shellStream = stream
    attachShellInput(context, stream, () => 0)
    const terminal = new ServiceSocketTerminal(context)

    terminal.handleData('ls\r')

    expect(stream.write).toHaveBeenCalledWith(Buffer.from('ls\r'))
    expect(socket.disconnect).not.toHaveBeenCalled()
  })

  it('drops input past the cap, tells the client and disconnects once', () => {
    const { context, socket } = createContext((config) => {
      config.ssh.maxQueuedInputBytes = 1024
    })
    const stream = createShellStream()
    stream.writableLength = 1000
    context.state.shellStream = stream
    attachShellInput(context, stream, () => 0)
    const terminal = new ServiceSocketTerminal(context)

    terminal.handleData('x'.repeat(100))
    terminal.handleData('y')

    expect(stream.write).not.toHaveBeenCalled()
    expect(errorsOf(socket)).toEqual([expect.stringContaining('input limit')])
    expect(socket.disconnect).toHaveBeenCalledTimes(1)
  })

  it('counts multi-byte characters by their encoded size', () => {
    const { context } = createContext((config) => {
      config.ssh.maxQueuedInputBytes = 5
    })
    const stream = createShellStream()
    context.state.shellStream = stream
    attachShellInput(context, stream, () => 0)
    const terminal = new ServiceSocketTerminal(context)

    terminal.handleData('ééé')

    expect(stream.write).not.toHaveBeenCalled()
  })
})

describe('exec concurrency', () => {
  it('refuses exec past the limit and frees the slot when a command finishes', async () => {
    const { context, socket, services } = createContext((config) => {
      config.ssh.maxConcurrentExecs = 2
    })
    withSession(context)
    const pending: Array<() => void> = []
    vi.mocked(services.ssh.exec).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(() => {
            resolve({ ok: true, value: { stdout: Buffer.from('out'), stderr: Buffer.alloc(0), code: 0 } })
          })
        })
    )
    const terminal = new ServiceSocketTerminal(context)

    const first = terminal.handleExec({ command: 'one' })
    const second = terminal.handleExec({ command: 'two' })
    await terminal.handleExec({ command: 'three' })

    expect(services.ssh.exec).toHaveBeenCalledTimes(2)
    expect(errorsOf(socket)).toEqual([expect.stringContaining('Too many exec')])

    pending[0]?.()
    await first
    const fourth = terminal.handleExec({ command: 'four' })
    expect(services.ssh.exec).toHaveBeenCalledTimes(3)

    for (const release of pending.slice(1)) {
      release()
    }
    await Promise.all([second, fourth])
  })

  it('holds the slot until queued output has drained', async () => {
    vi.useFakeTimers()
    const { context, socket, services } = createContext((config) => {
      config.ssh.maxConcurrentExecs = 1
    })
    withSession(context)
    socket.conn.writeBuffer = [{ type: 'message', data: Buffer.alloc(1024 * 1024) }]
    const terminal = new ServiceSocketTerminal(context)

    let finished = false
    const first = terminal.handleExec({ command: 'big' }).then(() => {
      finished = true
    })
    await vi.advanceTimersByTimeAsync(200)
    expect(finished).toBe(false)

    await terminal.handleExec({ command: 'next' })
    expect(errorsOf(socket)).toEqual([expect.stringContaining('Too many exec')])

    socket.conn.writeBuffer = []
    socket.conn.emit('drain')
    await first
    expect(finished).toBe(true)
    expect(services.ssh.exec).toHaveBeenCalledTimes(1)
  })

  it('drops the result of an exec whose connection was replaced', async () => {
    const { context, socket, services } = createContext()
    withSession(context)
    const exec = deferred<Awaited<ReturnType<Services['ssh']['exec']>>>({
      ok: true,
      value: { stdout: Buffer.from('old-host-output'), stderr: Buffer.alloc(0), code: 0 }
    })
    vi.mocked(services.ssh.exec).mockReturnValue(exec.promise)
    const terminal = new ServiceSocketTerminal(context)

    const running = terminal.handleExec({ command: 'whoami' })
    context.state.connectionId = 'conn-2'
    exec.settle()
    await running

    const data = socket.emit.mock.calls.filter(([event]) => event === SOCKET_EVENTS.SSH_DATA)
    expect(data).toEqual([])
  })
})

describe('one shell per connection', () => {
  it('opens the shell once however often terminal is sent', async () => {
    const { context, services } = createContext()
    withSession(context)
    const terminal = new ServiceSocketTerminal(context)

    await Promise.all([
      terminal.handleTerminal({}),
      terminal.handleTerminal({}),
      terminal.handleTerminal({})
    ])
    await terminal.handleTerminal({})

    expect(services.ssh.shell).toHaveBeenCalledTimes(1)
  })

  it('opens a new shell after a login replaced the connection', async () => {
    const { context, services } = createContext()
    withSession(context)
    const terminal = new ServiceSocketTerminal(context)

    await terminal.handleTerminal({})
    context.state.connectionId = 'conn-2'
    context.state.shellStream = null
    await terminal.handleTerminal({})

    expect(services.ssh.shell).toHaveBeenCalledTimes(2)
  })

  it('lets a failed shell be retried', async () => {
    const { context, services } = createContext()
    withSession(context)
    vi.mocked(services.ssh.shell).mockResolvedValueOnce({ ok: false, error: new Error('no shell') })
    const terminal = new ServiceSocketTerminal(context)

    await terminal.handleTerminal({})
    await terminal.handleTerminal({})

    expect(services.ssh.shell).toHaveBeenCalledTimes(2)
  })

  it('ignores output and close from a shell that is no longer current', async () => {
    const { context, socket, services } = createContext()
    withSession(context)
    const stream = createShellStream()
    vi.mocked(services.ssh.shell).mockResolvedValueOnce({ ok: true, value: stream })
    const terminal = new ServiceSocketTerminal(context)
    await terminal.handleTerminal({})

    context.state.shellStream = null
    stream.emit('data', Buffer.from('stale'))
    stream.emit('close')

    expect(socket.emit.mock.calls.filter(([event]) => event === SOCKET_EVENTS.SSH_DATA)).toEqual([])
    expect(socket.disconnect).not.toHaveBeenCalled()
  })
})

describe('resize coalescing', () => {
  it('applies the first resize at once and the last of a burst after the interval', () => {
    vi.useFakeTimers()
    const { context, services } = createContext()
    withSession(context)
    vi.mocked(services.terminal.getTerminal).mockReturnValue({
      ok: true,
      value: { sessionId: 'session-1' as SessionId, term: 'xterm', rows: 24, cols: 80, env: {} }
    } as ReturnType<Services['terminal']['getTerminal']>)
    const stream = createShellStream()
    context.state.shellStream = stream
    const terminal = new ServiceSocketTerminal(context)

    terminal.handleResize({ rows: 10, cols: 10 })
    for (let i = 0; i < 100; i++) {
      terminal.handleResize({ rows: 20 + i, cols: 30 })
    }
    expect(stream.setWindow).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(50)
    expect(stream.setWindow).toHaveBeenCalledTimes(2)
    expect(stream.setWindow).toHaveBeenLastCalledWith(119, 30)
  })

  it('drops a pending resize when the socket disconnects', () => {
    vi.useFakeTimers()
    const { context, services } = createContext()
    withSession(context)
    vi.mocked(services.terminal.getTerminal).mockReturnValue({
      ok: true,
      value: { sessionId: 'session-1' as SessionId, term: 'xterm', rows: 24, cols: 80, env: {} }
    } as ReturnType<Services['terminal']['getTerminal']>)
    const stream = createShellStream()
    context.state.shellStream = stream
    const terminal = new ServiceSocketTerminal(context)

    terminal.handleResize({ rows: 10, cols: 10 })
    terminal.handleResize({ rows: 11, cols: 11 })
    terminal.handleDisconnect()
    vi.advanceTimersByTime(100)

    expect(stream.setWindow).toHaveBeenCalledTimes(1)
  })
})

describe('logins on one socket', () => {
  const request = {
    login: createTestLogin({
      username: TEST_USERNAME,
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      password: TEST_PASSWORD
    })
  }

  it('refuses a second login while the first is connecting', async () => {
    const { context, services } = createContext()
    const connecting = deferred(connected('conn-a'))
    vi.mocked(services.ssh.connect).mockReturnValue(connecting.promise)
    const auth = newAuth(context)

    const first = auth.handleAuthentication(request, 'client')
    await vi.waitFor(() => {
      expect(services.ssh.connect).toHaveBeenCalledTimes(1)
    })
    await auth.handleAuthentication(request, 'client')
    await auth.handleAuthentication(request, 'client')
    connecting.settle()
    await first

    expect(services.ssh.connect).toHaveBeenCalledTimes(1)
    expect(context.state.connectionId).toBe('conn-a')
  })

  it('closes the current connection before a new login replaces it', async () => {
    const { context, services } = createContext()
    vi.mocked(services.ssh.connect)
      .mockResolvedValueOnce(connected('conn-a'))
      .mockResolvedValueOnce(connected('conn-b'))
    const auth = newAuth(context)

    await auth.handleAuthentication(request, 'client')
    const stream = createShellStream()
    context.state.shellStream = stream
    await auth.handleAuthentication(request, 'client')

    expect(services.ssh.disconnect).toHaveBeenCalledTimes(1)
    expect(services.ssh.disconnect).toHaveBeenCalledWith('conn-a')
    expect(context.state.connectionId).toBe('conn-b')
    expect(context.state.shellStream).toBeNull()
  })

  it('closes a connection that completes after the socket disconnected', async () => {
    const { context, services } = createContext()
    const connecting = deferred(connected('conn-late'))
    vi.mocked(services.ssh.connect).mockReturnValue(connecting.promise)
    const auth = newAuth(context)
    const control = new ServiceSocketControl(context)

    const login = auth.handleAuthentication(request, 'client')
    await vi.waitFor(() => {
      expect(services.ssh.connect).toHaveBeenCalledTimes(1)
    })
    control.handleDisconnect()
    connecting.settle()
    await login

    expect(services.ssh.disconnect).toHaveBeenCalledWith('conn-late')
    expect(context.state.connectionId).toBeNull()
    expect(services.terminal.destroy).toHaveBeenCalled()
  })
})

/** A connection whose shell is open and whose visitor typed a password */
const givePasswordReplay = (context: AdapterContext, stream: SSH2Stream): void => {
  context.state.connectionId = 'conn-replay'
  context.state.shellConnectionId = 'conn-replay'
  context.state.shellStream = stream
  attachShellInput(context, stream, () => 0)
  context.state.replayCredential = {
    kind: 'password',
    connectionId: 'conn-replay',
    password: TEST_PASSWORD
  }
}

describe('credential replay and the input cap', () => {
  it('does not queue a replay towards a peer whose input is full', () => {
    const { context, socket } = createContext((config) => {
      config.options.allowReplay = true
      config.ssh.maxQueuedInputBytes = 64
    })
    const stream = createShellStream()
    stream.writableLength = 64
    context.state.shellStream = stream
    givePasswordReplay(context, stream)
    const control = new ServiceSocketControl(context)

    control.handleControl('replayCredentials')

    expect(stream.write).not.toHaveBeenCalled()
    expect(errorsOf(socket)).toEqual(['Remote end is not reading input'])
  })

  it('replays while the queue has room', () => {
    const { context } = createContext((config) => {
      config.options.allowReplay = true
    })
    const stream = createShellStream()
    context.state.shellStream = stream
    givePasswordReplay(context, stream)
    const control = new ServiceSocketControl(context)

    control.handleControl('replayCredentials')

    expect(stream.write).toHaveBeenCalledWith(Buffer.from(`${TEST_PASSWORD}\n`))
  })
})
