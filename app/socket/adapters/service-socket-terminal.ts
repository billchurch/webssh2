import {
  budgetOwnerOf,
  dropSocket,
  type AdapterContext,
  type SSH2Stream
} from './service-socket-shared.js'
import type { TerminalSettings, ExecRequestPayload } from '../../types/contracts/v1/socket.js'
import type { SessionId } from '../../types/branded.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { VALIDATION_MESSAGES } from '../../constants/validation.js'
import { buildTerminalDefaults, createConnectionIdentifier } from './ssh-config.js'
import { emitSocketLog, type SocketLogOptions } from '../../logging/socket-logger.js'
import type { LogLevel } from '../../logging/levels.js'
import {
  resolveSocketBudgetLimits,
  admitExec,
  decideResize,
  type SocketBudgetLimits,
  type ExecLimitReached
} from '../socket-budget.js'
import {
  createTerminalInput,
  readSshTransportQueue,
  readWritableLength,
  type InputRefusal,
  type TerminalInputController
} from './terminal-input.js'
import {
  createOutputFlowController,
  waitForOutputDrain,
  type OutputConn,
  type OutputFlowController
} from './socket-output-flow.js'
import { admitSocketOutput, noteSocketOutput } from './socket-output-budget.js'

interface TerminalConfig {
  sessionId: SessionId
  term: string
  rows: number
  cols: number
  env: Record<string, string>
}

interface TerminalDimensions {
  rows: number
  cols: number
}

function isDimensions(value: unknown): value is TerminalDimensions {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { rows, cols } = value as Record<string, unknown>
  return Number.isInteger(rows) && Number.isInteger(cols)
}

const INPUT_LIMIT_MESSAGE = 'Terminal input limit exceeded: the remote end is not reading input'
const EXEC_LIMIT_MESSAGE = 'Too many exec requests running on this connection'
const noTransportQueue = (): number => 0
const EXEC_OUTPUT_BUSY_MESSAGE = 'Server busy: output limit reached, exec result dropped'

export { getWebSocketBufferedBytes, computeBackpressureAction } from '../backpressure.js'

function describeInputRefusal(refusal: InputRefusal): string {
  switch (refusal.kind) {
    case 'chunk_too_large':
      return 'Terminal input payload exceeded the size limit'
    case 'queue_full':
      return 'Queued terminal input exceeded the limit'
    case 'total_full':
      return 'Queued terminal input across all sockets exceeded the limit'
    default: {
      const unhandled: never = refusal
      return unhandled
    }
  }
}

function inputRefusalData(refusal: InputRefusal): Record<string, unknown> {
  switch (refusal.kind) {
    case 'chunk_too_large':
      return { limit: 'input_chunk', incoming_bytes: refusal.incomingBytes, max_bytes: refusal.limit }
    case 'queue_full':
      return {
        limit: 'input_queue',
        queued_bytes: refusal.queuedBytes,
        incoming_bytes: refusal.incomingBytes,
        max_bytes: refusal.limit
      }
    case 'total_full':
      return {
        limit: 'total_input_queue',
        total_bytes: refusal.totalBytes,
        incoming_bytes: refusal.incomingBytes,
        max_bytes: refusal.limit
      }
    default: {
      const unhandled: never = refusal
      return unhandled
    }
  }
}

/**
 * Give the socket's shell stream its input flow (replacing any earlier one).
 * `transport` is the connection's TCP socket, whose queue counts too.
 */
export function attachShellInput(
  context: AdapterContext,
  stream: SSH2Stream,
  transportQueuedBytes: () => number
): TerminalInputController {
  const limits = resolveSocketBudgetLimits(context.config)
  context.state.shellInput?.destroy()
  let input: TerminalInputController | null = null
  const budget = context.services.budgets.queuedInput.open({
    owner: budgetOwnerOf(context),
    measure: () => input?.queuedBytes() ?? 0,
    evict: () => {
      evictForInputTotal(context)
    }
  })
  input = createTerminalInput({
    budget,
    sink: stream,
    transportQueuedBytes,
    maxQueuedBytes: limits.maxQueuedInputBytes,
    maxChunkBytes: limits.maxInputChunkBytes,
    directWriteMark: limits.inputDirectWriteMark,
    flushIntervalMs: limits.inputFlushIntervalMs,
    debug: context.debug
  })
  context.state.shellInput = input
  return input
}

/**
 * Process-wide queued input is full and this socket holds more than the one
 * asking for room: it is disconnected like a socket past its own cap.
 */
function evictForInputTotal(context: AdapterContext): void {
  emitSocketLog(context, 'warn', 'socket_limit', 'Total terminal input limit reached; disconnecting', {
    status: 'failure',
    reason: 'Queued terminal input across all sockets exceeded the limit',
    data: { limit: 'total_input_queue' }
  })
  context.socket.emit(SOCKET_EVENTS.SSH_ERROR, INPUT_LIMIT_MESSAGE)
  dropSocket(context)
}

export class ServiceSocketTerminal {
  private readonly limits: SocketBudgetLimits
  /** Connection the shell was opened (or is opening) on; one shell per connection */
  private shellConnectionId: string | null = null
  private outputFlow: OutputFlowController | null = null
  private activeExecs = 0
  private inputLimitReached = false
  private lastResizeAt: number | null = null
  private pendingResize: TerminalDimensions | null = null
  private resizeTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly context: AdapterContext) {
    this.limits = resolveSocketBudgetLimits(context.config)
  }

  async handleTerminal(settings: TerminalSettings): Promise<void> {
    try {
      const connectionId = this.claimShell()
      if (connectionId === null) {
        return
      }

      const shellResult = await this.startShell(settings)
      if (shellResult === null) {
        this.shellConnectionId = null
        return
      }

      if (this.context.state.connectionId !== connectionId) {
        // The connection was replaced or closed while the shell opened
        shellResult.destroy()
        return
      }

      this.context.state.shellConnectionId = connectionId
      this.setupShellDataFlow(shellResult)
      this.context.debug('Terminal created successfully')
    } catch (error) {
      this.shellConnectionId = null
      const message = error instanceof Error ? error.message : 'Terminal setup failed'
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, message)
      this.context.debug('Terminal error:', error)
    }
  }

  /**
   * Reserve the shell for the current connection: one shell per connection,
   * so a repeated `terminal` cannot stack streams. Returns the connection id,
   * or null when there is no session or its shell is already open.
   */
  private claimShell(): string | null {
    if (!this.hasActiveSession()) {
      return null
    }
    const connectionId = this.context.state.connectionId
    if (connectionId === this.shellConnectionId) {
      this.context.debug('Terminal ignored: a shell is already open on this connection')
      return null
    }
    this.shellConnectionId = connectionId
    return connectionId
  }

  private async startShell(settings: TerminalSettings): Promise<SSH2Stream | null> {
    const terminalConfig = this.buildTerminalConfig(settings)
    if (!this.createTerminal(terminalConfig)) {
      return null
    }
    return this.openShell(terminalConfig)
  }

  /** Stop timers and flow control when the socket disconnects */
  handleDisconnect(): void {
    if (this.resizeTimer !== null) {
      clearTimeout(this.resizeTimer)
      this.resizeTimer = null
    }
    this.pendingResize = null
    this.outputFlow?.destroy()
    this.outputFlow = null
  }

  /**
   * Resizes reach the peer at most once per interval; a burst is coalesced
   * and its last size applied when the interval ends.
   */
  handleResize(dimensions: unknown): void {
    if (!isDimensions(dimensions)) {
      this.context.debug('Resize ignored: invalid dimensions')
      return
    }

    if (this.context.state.sessionId === null) {
      this.context.debug('Resize ignored: No session ID yet')
      return
    }

    const decision = decideResize(Date.now(), this.lastResizeAt, this.limits.resizeMinIntervalMs)
    if (decision.kind === 'defer') {
      this.pendingResize = { rows: dimensions.rows, cols: dimensions.cols }
      this.resizeTimer ??= setTimeout(() => {
        this.resizeTimer = null
        const pending = this.pendingResize
        this.pendingResize = null
        if (pending !== null && this.context.state.socketClosed !== true) {
          this.runResize(pending)
        }
      }, decision.delayMs)
      return
    }

    this.runResize(dimensions)
  }

  private runResize(dimensions: TerminalDimensions): void {
    const sessionId = this.context.state.sessionId
    if (sessionId === null) {
      return
    }
    this.lastResizeAt = Date.now()
    try {
      this.applyResize(sessionId, dimensions)
    } catch (error) {
      this.context.debug('Resize error:', error)
    }
  }

  private applyResize(sessionId: SessionId, dimensions: TerminalDimensions): void {
    const terminalResult = this.context.services.terminal.getTerminal(sessionId)

    if (terminalResult.ok && terminalResult.value !== null) {
      const result = this.context.services.terminal.resize(sessionId, dimensions)

      if (result.ok) {
        emitSocketLog(this.context, 'info', 'pty_resize', 'Terminal resized', {
          status: 'success',
          data: { rows: dimensions.rows, cols: dimensions.cols }
        })
      } else {
        this.context.debug('Resize failed:', result.error)
        emitSocketLog(this.context, 'warn', 'pty_resize', 'Terminal resize failed', {
          status: 'failure',
          reason: result.error.message,
          data: { rows: dimensions.rows, cols: dimensions.cols }
        })
      }
    } else {
      this.context.debug('Resize ignored: Terminal not created yet for session', sessionId)
      this.context.state.initialTermSettings.rows = dimensions.rows
      this.context.state.initialTermSettings.cols = dimensions.cols
      emitSocketLog(this.context, 'debug', 'pty_resize', 'Resize deferred until terminal is ready', {
        data: { rows: dimensions.rows, cols: dimensions.cols }
      })
      return
    }

    // Send resize to the appropriate protocol service
    if (this.context.protocol === 'telnet') {
      this.resizeTelnet(dimensions)
    } else if (this.context.state.shellStream?.setWindow !== undefined) {
      this.context.state.shellStream.setWindow(dimensions.rows, dimensions.cols)
    }
  }

  private resizeTelnet(dimensions: TerminalDimensions): void {
    const telnetService = this.context.services.telnet
    if (telnetService === undefined || this.context.state.connectionId === null) {
      return
    }

    const connectionId = createConnectionIdentifier(this.context)
    if (connectionId === null) {
      return
    }

    const result = telnetService.resize(connectionId, dimensions.rows, dimensions.cols)
    if (!result.ok) {
      this.context.debug('Telnet resize failed:', result.error.message)
    }
  }

  handleData(data: unknown): void {
    const input = this.context.state.shellInput
    if (input === null) {
      return
    }

    // Writable.write throws on anything other than a string or Buffer
    if (typeof data !== 'string' && !Buffer.isBuffer(data)) {
      this.context.debug('Data ignored: payload is not a string or Buffer')
      return
    }

    if (this.inputLimitReached) {
      return
    }

    // Input waiting for the peer is capped (merged input, the stream's
    // queue and the TCP socket's queue); the cap leaves room for pastes
    // while the peer catches up
    const pushed = input.push(data)
    if (!pushed.ok) {
      this.rejectInputOverflow(pushed.error)
    }
  }

  /**
   * The peer has stopped reading and queued input reached its cap, or one
   * payload was larger than any client sends: drop the input, tell the
   * client and end the socket's session.
   */
  private rejectInputOverflow(refusal: InputRefusal): void {
    this.inputLimitReached = true
    emitSocketLog(this.context, 'warn', 'socket_limit', 'Terminal input limit reached; disconnecting', {
      status: 'failure',
      reason: describeInputRefusal(refusal),
      data: inputRefusalData(refusal)
    })
    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, INPUT_LIMIT_MESSAGE)
    this.context.socket.disconnect()
  }

  async handleExec(request: ExecRequestPayload): Promise<void> {
    if (this.context.state.connectionId === null) {
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, VALIDATION_MESSAGES.NO_SSH_CONNECTION)
      return
    }

    const { command } = request
    const slot = admitExec(this.activeExecs, this.limits.maxConcurrentExecs)
    if (!slot.ok) {
      this.rejectExecLimit(command, slot.error)
      return
    }

    this.activeExecs = slot.value
    try {
      const connectionId = createConnectionIdentifier(this.context)
      if (connectionId === null) {
        this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, VALIDATION_MESSAGES.NO_SSH_CONNECTION)
        return
      }

      await this.performExec(command, connectionId)
      // The slot is held until the output has left the server
      await waitForOutputDrain(this.getOutputConn, this.limits, this.isSocketClosed)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Exec failed'
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, message)
      this.logExecFailure(command, 0, message, 'error')
    } finally {
      this.activeExecs -= 1
    }
  }

  private rejectExecLimit(command: string, limit: ExecLimitReached): void {
    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, EXEC_LIMIT_MESSAGE)
    emitSocketLog(this.context, 'warn', 'socket_limit', 'Exec refused: too many running', {
      status: 'failure',
      subsystem: 'exec',
      reason: EXEC_LIMIT_MESSAGE,
      data: { limit: 'exec_concurrency', active: limit.active, max: limit.limit, command }
    })
  }

  private readonly getOutputConn = (): OutputConn | null => {
    const conn: unknown = (this.context.socket as { conn?: unknown }).conn
    if (typeof conn !== 'object' || conn === null) {
      return null
    }
    return conn as OutputConn
  }

  private readonly isSocketClosed = (): boolean => this.context.state.socketClosed === true

  private hasActiveSession(): boolean {
    if (this.context.state.sessionId === null || this.context.state.connectionId === null) {
      this.context.debug('No session or connection for terminal')
      return false
    }

    return true
  }

  private buildTerminalConfig(settings: TerminalSettings): TerminalConfig {
    const defaults = buildTerminalDefaults(settings, this.context)

    return {
      sessionId: this.context.state.sessionId as SessionId,
      term: defaults.term,
      rows: defaults.rows,
      cols: defaults.cols,
      env: defaults.env
    }
  }

  private createTerminal(config: TerminalConfig): boolean {
    const terminalResult = this.context.services.terminal.create(config)

    if (terminalResult.ok) {
      return true
    }

    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, terminalResult.error.message)
    return false
  }

  private async openShell(config: TerminalConfig): Promise<SSH2Stream | null> {
    const connectionId = createConnectionIdentifier(this.context)

    if (connectionId === null) {
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, VALIDATION_MESSAGES.NO_SSH_CONNECTION)
      return null
    }

    this.context.debug('Opening shell with config:', {
      term: config.term,
      rows: config.rows,
      cols: config.cols,
      hasEnv: Object.keys(config.env).length > 0,
      protocol: this.context.protocol
    })

    const shellOptions = {
      term: config.term,
      rows: config.rows,
      cols: config.cols,
      env: config.env
    }

    // Use telnet service for shell when protocol is telnet
    if (this.context.protocol === 'telnet') {
      const telnetService = this.context.services.telnet
      if (telnetService === undefined) {
        this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, 'Telnet service not available')
        return null
      }

      const shellResult = await telnetService.shell(connectionId, shellOptions)
      if (shellResult.ok) {
        return shellResult.value
      }

      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, shellResult.error.message)
      return null
    }

    const shellResult = await this.context.services.ssh.shell(connectionId, shellOptions)

    if (shellResult.ok) {
      return shellResult.value
    }

    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, shellResult.error.message)
    return null
  }

  private setupShellDataFlow(stream: SSH2Stream): void {
    this.context.state.shellStream = stream
    attachShellInput(this.context, stream, this.resolveTransportQueue())
    const isCurrent = (): boolean => this.context.state.shellStream === stream

    // Get rate limit configuration (0 = unlimited)
    const rateLimitBytesPerSec = this.context.config.ssh.outputRateLimitBytesPerSec ?? 0

    let rateLimitState:
      | { bytesInWindow: number; windowStart: number; paused: boolean }
      | null = rateLimitBytesPerSec > 0 ? { bytesInWindow: 0, windowStart: Date.now(), paused: false } : null

    // Pause the stream while the socket has too much queued for the browser
    // (any transport: WebSocket buffer or packets a poller has not fetched)
    this.outputFlow?.destroy()
    const outputFlow = createOutputFlowController({
      getConn: this.getOutputConn,
      source: stream,
      limits: this.limits,
      isHeldElsewhere: () => rateLimitState?.paused === true,
      debug: this.context.debug
    })
    this.outputFlow = outputFlow
    // Check queued output after each emit (standard Node.js streams
    // pattern), for this socket and for the process-wide budget
    const afterEmit = (): void => {
      outputFlow.afterEmit()
      noteSocketOutput(this.context)
    }

    stream.on('data', (chunk: Buffer) => {
      if (!isCurrent()) {
        // A replaced connection's shell: its output is not this session's
        return
      }

      const chunkSize = chunk.length

      // Apply rate limiting if configured
      if (rateLimitState !== null) {
        const now = Date.now()
        const windowElapsed = now - rateLimitState.windowStart

        // Reset window every second
        if (windowElapsed >= 1000) {
          rateLimitState.bytesInWindow = 0
          rateLimitState.windowStart = now
        }

        // Check if we would exceed rate limit
        if (rateLimitState.bytesInWindow + chunkSize > rateLimitBytesPerSec) {
          if (!rateLimitState.paused) {
            stream.pause()
            rateLimitState.paused = true
            this.context.debug('Rate limit reached, pausing SSH stream')
          }

          // Schedule resume at next window
          const delayMs = 1000 - windowElapsed
          setTimeout(() => {
            if (rateLimitState !== null) {
              rateLimitState.bytesInWindow = 0
              rateLimitState.windowStart = Date.now()
              rateLimitState.paused = false
              if (!outputFlow.isPaused()) {
                stream.resume()
              }
              this.context.debug('Rate limit window reset, resuming SSH stream')
            }
          }, delayMs)

          return
        }

        rateLimitState.bytesInWindow += chunkSize
      }

      this.context.socket.emit(SOCKET_EVENTS.SSH_DATA, chunk)
      afterEmit()
    })

    stream.on('close', () => {
      outputFlow.destroy()
      rateLimitState = null
      if (!isCurrent()) {
        // Closed because a new login replaced its connection
        return
      }
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, VALIDATION_MESSAGES.CONNECTION_CLOSED)
      this.context.socket.disconnect()
    })
  }

  /**
   * What the current connection has queued below the shell stream: the
   * telnet socket's queue, or for SSH the TCP socket's queue plus packets
   * ssh2 holds back during a key exchange. 0 when it cannot be found.
   */
  private resolveTransportQueue(): () => number {
    const connectionId = createConnectionIdentifier(this.context)
    if (connectionId === null) {
      return noTransportQueue
    }
    try {
      if (this.context.protocol === 'telnet') {
        const status = this.context.services.telnet?.getConnectionStatus(connectionId)
        if (status === undefined || !status.ok || status.value === null) {
          return noTransportQueue
        }
        const socket: unknown = Reflect.get(status.value, 'socket')
        return () => readWritableLength(socket)
      }
      const status = this.context.services.ssh.getConnectionStatus(connectionId)
      if (!status.ok || status.value === null) {
        return noTransportQueue
      }
      const { client } = status.value
      return () => readSshTransportQueue(client)
    } catch {
      return noTransportQueue
    }
  }

  private logExecSuccess(
    command: string,
    durationMs: number,
    result: { stdout: Buffer; stderr: Buffer; code: number }
  ): void {
    const status = result.code === 0 ? 'success' : 'failure'
    const level: LogLevel = status === 'success' ? 'info' : 'warn'
    const logOptions: SocketLogOptions = {
      status,
      subsystem: 'exec',
      durationMs,
      bytesOut: result.stdout.length + result.stderr.length,
      bytesIn: Buffer.byteLength(command),
      ...(status === 'failure' ? { reason: `Command exited with code ${result.code}` } : {}),
      data: {
        command,
        exit_code: result.code
      }
    }

    emitSocketLog(this.context, level, 'ssh_command', 'SSH exec command completed', logOptions)
  }

  private logExecFailure(command: string, durationMs: number, reason: string, level: LogLevel): void {
    emitSocketLog(this.context, level, 'ssh_command', 'SSH exec command failed', {
      status: 'failure',
      subsystem: 'exec',
      durationMs,
      reason,
      data: {
        command
      }
    })
  }

  /**
   * The result is queued for the client in one piece: it needs room in the
   * process-wide output budget first. Sent as bytes, so output that is not
   * text is not inflated by decoding or JSON escaping.
   */
  private sendExecResult(
    command: string,
    start: number,
    result: { stdout: Buffer; stderr: Buffer; code: number }
  ): void {
    if (!admitSocketOutput(this.context, result.stdout.length + result.stderr.length)) {
      this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, EXEC_OUTPUT_BUSY_MESSAGE)
      this.logExecFailure(command, Date.now() - start, EXEC_OUTPUT_BUSY_MESSAGE, 'warn')
      return
    }
    this.context.socket.emit(SOCKET_EVENTS.SSH_DATA, result.stdout)
    if (result.stderr.length > 0) {
      this.context.socket.emit(SOCKET_EVENTS.SSH_DATA, result.stderr)
    }
    noteSocketOutput(this.context)
    this.logExecSuccess(command, Date.now() - start, result)
  }

  private async performExec(
    command: string,
    connectionId: ReturnType<typeof createConnectionIdentifier>
  ): Promise<void> {
    if (connectionId === null) {
      return
    }

    const start = Date.now()
    const owner = this.context.state.connectionId
    const result = await this.context.services.ssh.exec(connectionId, command)

    if (this.context.state.connectionId !== owner) {
      // The connection was replaced or closed while the command ran
      this.context.debug('Exec result dropped: its connection is no longer current')
      return
    }

    if (result.ok) {
      this.sendExecResult(command, start, result.value)
      return
    }

    this.context.socket.emit(SOCKET_EVENTS.SSH_ERROR, result.error.message)
    this.logExecFailure(command, Date.now() - start, result.error.message, 'warn')
  }
}
