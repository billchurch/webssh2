import type { ClientChannel } from 'ssh2'
import type { ConnectionId } from '../../types/branded.js'
import { ok, err, type Result } from '../../state/types.js'
import type { ExecResult, SSHConnection } from '../interfaces.js'
import type { ConnectionPool } from './connection-pool.js'
import type { ConnectionLogger, ConnectionLogBase } from './connection-logger.js'
import type { LogLevel } from '../../logging/levels.js'
import type { LogStatus } from '../../logging/log-context.js'
import type { BudgetHandle, ResourceBudget } from '../resource-budget.js'
import { ByteAccumulator } from '../../utils/byte-accumulator.js'
import { coalesceChannelInput } from './channel-flow.js'

/** Error for an exec whose output did not fit the process-wide budget */
export const EXEC_BUDGET_MESSAGE = 'Server busy: exec output limit reached, command stopped'

type DebugLogger = (message?: unknown, ...params: unknown[]) => void
interface ExecDependencies {
  readonly pool: ConnectionPool
  readonly connectionLogger: ConnectionLogger
  readonly debug: DebugLogger
  readonly maxExecOutputBytes: number
  /** Process-wide budget for output held while commands run */
  readonly budget: ResourceBudget
  /** Who each connection works for, to weigh its holders together */
  readonly owners?: WeakMap<object, string>
}
interface ExecInput {
  readonly connectionId: ConnectionId
  readonly command: string
}
interface ExecCallbackContext {
  readonly connection: SSHConnection
  readonly command: string
  readonly baseInfo: ConnectionLogBase
  readonly start: number
  readonly resolve: (result: Result<ExecResult>) => void
  readonly debug: DebugLogger
  readonly connectionLogger: ConnectionLogger
}
interface ExecStreamContext extends ExecCallbackContext {
  readonly stream: ClientChannel
}
interface ExecCloseContext extends ExecCallbackContext {
  readonly stdout: Buffer
  readonly stderr: Buffer
  readonly code: number
}

export async function executeSshCommand(
  deps: ExecDependencies,
  input: ExecInput
): Promise<Result<ExecResult>> {
  const readyResult = getReadyConnection(deps, input)
  if (!readyResult.ok) {
    return err(readyResult.error)
  }
  const { connection, baseInfo } = readyResult.value
  deps.debug('Executing command:', input.command)
  return runCommand(deps, { connection, command: input.command, baseInfo })
}

function getReadyConnection(
  deps: ExecDependencies,
  input: ExecInput
): Result<{ connection: SSHConnection; baseInfo: ConnectionLogBase }> {
  const connection = deps.pool.get(input.connectionId)
  if (connection === undefined) {
    return err(new Error('Connection not found'))
  }

  if (connection.status !== 'connected') {
    deps.connectionLogger.log(
      deps.connectionLogger.baseFromConnection(connection),
      'warn',
      'ssh_command',
      'SSH exec command rejected',
      {
        connectionId: connection.id,
        status: 'failure',
        subsystem: 'exec',
        reason: 'Connection not ready',
        data: { command: input.command }
      }
    )
    return err(new Error('Connection not ready'))
  }

  return ok({ connection, baseInfo: deps.connectionLogger.baseFromConnection(connection) })
}

function runCommand(
  deps: ExecDependencies,
  context: { connection: SSHConnection; command: string; baseInfo: ConnectionLogBase }
): Promise<Result<ExecResult>> {
  return new Promise((resolve) => {
    const start = Date.now()
    try {
      context.connection.client.exec(
        context.command,
        createExecCallback({
          connection: context.connection,
          command: context.command,
          baseInfo: context.baseInfo,
          start,
          resolve,
          debug: deps.debug,
          connectionLogger: deps.connectionLogger,
          maxExecOutputBytes: deps.maxExecOutputBytes,
          budget: deps.budget,
          owners: deps.owners
        })
      )
    } catch (error) {
      const failure = error instanceof Error ? error : new Error('Exec failed')
      logThrownExecError(deps, context, failure)
      resolve(err(failure))
    }
  })
}

interface ExecCallbackContextWithConfig extends ExecCallbackContext {
  readonly maxExecOutputBytes: number
  readonly budget: ResourceBudget
  readonly owners: WeakMap<object, string> | undefined
}

function createExecCallback(
  context: ExecCallbackContextWithConfig
): (error: Error | undefined, stream: ClientChannel) => void {
  return (error, stream) => {
    if (error !== undefined) {
      handleExecStartError(error, context)
      return
    }

    coalesceChannelInput(stream)
    monitorStream({ ...context, stream })
  }
}

function handleExecStartError(error: Error, context: ExecCallbackContext): void {
  context.debug('Failed to execute command:', error)
  context.connectionLogger.log(
    context.baseInfo,
    'warn',
    'ssh_command',
    'SSH exec command failed to start',
    {
      connectionId: context.connection.id,
      status: 'failure',
      subsystem: 'exec',
      reason: error.message,
      data: { command: context.command }
    }
  )
  context.resolve(err(error))
}

interface ExecStreamContextWithConfig extends ExecStreamContext {
  readonly maxExecOutputBytes: number
  readonly budget: ResourceBudget
  readonly owners: WeakMap<object, string> | undefined
}

/**
 * The output an exec holds counts against the process-wide budget. An exec
 * that cannot grow (or is evicted to make room for a smaller one) is
 * stopped: its channel is closed and it fails with EXEC_BUDGET_MESSAGE.
 */
interface ExecOutputAccount {
  /** False once the exec has been stopped for the budget */
  take(bytes: number): boolean
  /** True when the exec was stopped for the budget */
  stopped(): boolean
  release(): void
}

function openExecOutputAccount(context: ExecStreamContextWithConfig): ExecOutputAccount {
  let stopped = false
  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    handle.release()
    context.debug('Exec stopped: process-wide exec output budget reached')
    closeExecChannel(context.stream)
    context.resolve(err(new Error(EXEC_BUDGET_MESSAGE)))
  }
  const handle: BudgetHandle = context.budget.open({
    evict: stop,
    owner: context.owners?.get(context.connection.client),
    tag: context.connection.client
  })
  return {
    take(bytes: number): boolean {
      if (stopped) {
        return false
      }
      if (!handle.grow(bytes).ok) {
        stop()
        return false
      }
      return true
    },
    stopped: () => stopped,
    release(): void {
      handle.release()
    }
  }
}

function closeExecChannel(stream: ClientChannel): void {
  try {
    stream.close()
  } catch {
    // The channel is already gone
  }
}

/**
 * One output stream of an exec (stdout or stderr), kept as the bytes the
 * server sent: never decoded here, so output that is not valid UTF-8 costs
 * what it weighs. Past the limit the rest is dropped and a notice appended.
 */
class ExecOutput {
  // One growing buffer, not one Buffer per chunk: a server that prints in
  // one-byte packets would otherwise cost hundreds of bytes per byte
  private readonly output = new ByteAccumulator()
  private bytes = 0
  private truncated = false

  constructor(
    private readonly limit: number,
    private readonly notice: string,
    private readonly account: ExecOutputAccount
  ) {}

  /** Keep a chunk; false once it was dropped for the limit or the budget */
  append(data: Buffer): boolean {
    if (this.bytes + data.length > this.limit) {
      if (!this.truncated) {
        this.truncated = true
        this.output.append(Buffer.from(this.notice))
      }
      return false
    }
    if (!this.account.take(data.length)) {
      return false
    }
    this.output.append(data)
    this.bytes += data.length
    return true
  }

  wasTruncated(): boolean {
    return this.truncated
  }

  value(): Buffer {
    return this.output.take()
  }
}

function monitorStream(context: ExecStreamContextWithConfig): void {
  const maxOutputBytes = context.maxExecOutputBytes
  const account = openExecOutputAccount(context)
  const stdout = new ExecOutput(maxOutputBytes, '\n[OUTPUT TRUNCATED: Exceeded maximum output size]\n', account)
  const stderr = new ExecOutput(maxOutputBytes, '\n[STDERR TRUNCATED: Exceeded maximum output size]\n', account)

  context.stream.on('data', (data: Buffer) => {
    if (!stdout.append(data) && stdout.wasTruncated()) {
      context.debug(`Exec stdout truncated at ${maxOutputBytes} bytes`)
    }
  })

  context.stream.stderr.on('data', (data: Buffer) => {
    if (!stderr.append(data) && stderr.wasTruncated()) {
      context.debug(`Exec stderr truncated at ${maxOutputBytes} bytes`)
    }
  })

  context.stream.on('close', (code: number) => {
    account.release()
    if (account.stopped()) {
      return
    }
    handleStreamClose({ ...context, stdout: stdout.value(), stderr: stderr.value(), code })
  })
}

function handleStreamClose(context: ExecCloseContext): void {
  context.connection.lastActivity = Date.now()
  context.debug('Command executed with code:', context.code)

  const status: LogStatus = context.code === 0 ? 'success' : 'failure'
  const level: LogLevel = status === 'success' ? 'info' : 'warn'
  const reason = status === 'failure' ? `Command exited with code ${context.code}` : undefined
  context.connectionLogger.log(context.baseInfo, level, 'ssh_command', 'SSH exec command completed', {
    connectionId: context.connection.id,
    status,
    subsystem: 'exec',
    durationMs: Date.now() - context.start,
    bytesIn: Buffer.byteLength(context.command),
    bytesOut: context.stdout.length + context.stderr.length,
    reason,
    data: {
      command: context.command,
      exit_code: context.code
    }
  })
  context.resolve(ok({
    stdout: context.stdout,
    stderr: context.stderr,
    code: context.code
  }))
}

function logThrownExecError(
  deps: ExecDependencies,
  context: { connection: SSHConnection; baseInfo: ConnectionLogBase; command: string },
  error: Error
): void {
  deps.connectionLogger.log(
    context.baseInfo,
    'error',
    'ssh_command',
    'SSH exec command threw error',
    {
      connectionId: context.connection.id,
      status: 'failure',
      subsystem: 'exec',
      reason: error.message,
      data: { command: context.command }
    }
  )
}
