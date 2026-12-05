/**
 * SSH service implementation
 */

import { randomUUID } from 'node:crypto'
import type {
  SSHService,
  SSHConfig,
  SSHConnection,
  ShellOptions,
  ExecResult,
  ServiceDependencies
} from '../interfaces.js'
import {
  createConnectionId,
  type ConnectionId,
  type SessionId
} from '../../types/branded.js'
import { ok, err, type Result } from '../../state/types.js'
import { Client as SSH2Client, type ClientChannel, type PseudoTtyOptions, type HostVerifier } from 'ssh2'
import type { SessionStore } from '../../state/store.js'
import debug from 'debug'
import { Duplex } from 'node:stream'
import { resolveAllowedTarget } from '../../ssh/hostname-resolver.js'
import {
  connectResolvedSocket,
  createBoundedResolver,
  isResolverBusy,
  replayLookup,
  type BoundedResolver,
  type ConnectSocket
} from '../../ssh/bounded-resolver.js'
import { ConnectionPool } from './connection-pool.js'
import {
  createConnectionLogger,
  type ConnectionLogBase,
  type ConnectionLogger
} from './connection-logger.js'
import { registerConnectionHandlers } from './connection-handlers.js'
import { executeSshCommand } from './exec-command.js'
import { createResourceBudgets, type ResourceBudgets } from '../resource-budget.js'
import { isAuthMethodAllowed } from '../../auth/auth-method-policy.js'
import { STREAM_LIMITS } from '../../constants/index.js'
import {
  createAlgorithmCapture,
  type AlgorithmCapture
} from './algorithm-capture.js'
import type { HostKeyService } from '../host-key/host-key-service.js'
import { createHostKeyVerifier } from '../host-key/host-key-verifier.js'
import { preferStoredHostKeyTypes } from '../host-key/host-key-decision.js'
import { guardLateCallback } from './late-callback-guard.js'
import { coalesceChannelInput, guardChannelFlow, limitChannelReadBuffer } from './channel-flow.js'

const logger = debug('webssh2:services:ssh')

/** Where ssh2 connects: an address, or a name with the addresses it resolved to. */
interface ConnectTarget {
  readonly host: string
  readonly addresses?: string[]
}
const ssh2ProtocolLogger = debug('webssh2:ssh2')

export class SSHServiceImpl implements SSHService {
  private readonly pool = new ConnectionPool()
  private readonly connectionTimeout: number
  private readonly keepaliveInterval: number
  private readonly keepaliveCountMax: number
  private readonly connectionLogger: ConnectionLogger
  private readonly keyboardInteractiveAllowed: boolean
  private readonly resolveHost: BoundedResolver
  private readonly connectSocket: ConnectSocket

  private readonly budgets: ResourceBudgets

  constructor(
    private readonly deps: ServiceDependencies,
    private readonly store: SessionStore,
    private readonly hostKeyService?: HostKeyService,
    budgets?: ResourceBudgets
  ) {
    this.budgets = budgets ?? createResourceBudgets(deps.config)
    this.connectionTimeout = deps.config.ssh.readyTimeout
    this.keepaliveInterval = deps.config.ssh.keepaliveInterval
    this.keepaliveCountMax = deps.config.ssh.keepaliveCountMax
    this.resolveHost = deps.resolveHost ?? createBoundedResolver()
    this.connectSocket = deps.connectSocket ?? connectResolvedSocket
    const structuredLogger = deps.createStructuredLogger({ namespace: 'webssh2:services:ssh' })
    this.connectionLogger = createConnectionLogger({
      structuredLogger,
      fallbackLogger: deps.logger
    })
    this.keyboardInteractiveAllowed = isAuthMethodAllowed(
      deps.config.ssh.allowedAuthMethods,
      'keyboard-interactive'
    )
    if (!this.keyboardInteractiveAllowed) {
      deps.logger.info('Keyboard-interactive authentication disabled by server policy')
    }
  }

  /**
   * Build SSH2 connection config and optionally create algorithm capture
   * @returns Object containing the connect config and optional algorithm capture
   */
  private buildConnectConfig(
    config: SSHConfig,
    target: ConnectTarget,
    hostVerifier?: HostVerifier
  ): {
    connectConfig: Parameters<SSH2Client['connect']>[0]
    algorithmCapture: AlgorithmCapture | null
  } {
    const connectConfig: Parameters<SSH2Client['connect']>[0] = {
      // The address allowedSubnets checked (or config.host without
      // restrictions); config.host stays the identity everywhere else
      host: target.host,
      port: config.port,
      username: config.username,
      readyTimeout: config.readyTimeout ?? this.connectionTimeout,
      keepaliveInterval: config.keepaliveInterval ?? this.keepaliveInterval,
      keepaliveCountMax: config.keepaliveCountMax ?? this.keepaliveCountMax,
      tryKeyboard: this.keyboardInteractiveAllowed
    }
    if (target.addresses !== undefined) {
      // A name resolved once already: ssh2 gets a socket that connects to
      // those addresses instead of resolving the name again
      const sock = this.connectSocket({
        host: target.host,
        port: config.port,
        lookup: replayLookup(target.addresses)
      })
      // ssh2 adds its own listeners only once client.connect() accepts the
      // config; until then a refused connection must not be an uncaught error
      sock.on('error', (error: Error) => {
        logger('Transport socket error: %s', error.message)
      })
      connectConfig.sock = sock
    }

    // Add authentication method
    if (config.password !== undefined && config.password !== '') {
      connectConfig.password = config.password
      logger('Password authentication configured')
    } else if (config.privateKey !== undefined && config.privateKey !== '') {
      connectConfig.privateKey = config.privateKey
      logger('Private key authentication configured')
      if (config.passphrase !== undefined && config.passphrase !== '') {
        connectConfig.passphrase = config.passphrase
        logger('Passphrase configured for private key')
      }
    } else {
      logger('WARNING: No authentication method configured (no password or private key)')
    }

    // Always use algorithms - from connection config or fallback to server config defaults
    // This ensures legacy SSH servers (e.g., only supporting diffie-hellman-group14-sha1) can connect
    const serverAlgorithms = this.deps.config.ssh.algorithms
    const algorithmsToUse = config.algorithms ?? {
      kex: serverAlgorithms.kex,
      cipher: serverAlgorithms.cipher,
      serverHostKey: serverAlgorithms.serverHostKey,
      hmac: serverAlgorithms.hmac,
      compress: serverAlgorithms.compress
    }

    if (config.algorithms === undefined) {
      // This should never happen in normal operation but protects against race conditions
      logger('WARNING: No algorithms in connection config, using server defaults')
    }

    connectConfig.algorithms = this.preferStoredHostKeyTypes(
      algorithmsToUse,
      config,
      hostVerifier !== undefined
    )

    // Enable ssh2 protocol-level debug when webssh2:ssh2 namespace is active
    // Also capture algorithm information for debug error pages
    let algorithmCapture: AlgorithmCapture | null = null
    if (ssh2ProtocolLogger.enabled) {
      algorithmCapture = createAlgorithmCapture()
      connectConfig.debug = (msg: string) => {
        ssh2ProtocolLogger(msg)
        algorithmCapture?.parse(msg)
      }
    }

    if (hostVerifier !== undefined) {
      connectConfig.hostVerifier = hostVerifier
    }

    return { connectConfig, algorithmCapture }
  }

  /**
   * With host key verification on for this connection (`verifying`), put
   * the host-key algorithms whose key
   * type the server store holds for this host first, so a server that still
   * has a stored key type presents that key. Nothing is added or removed.
   */
  private preferStoredHostKeyTypes<T extends { serverHostKey?: string[] }>(
    algorithms: T,
    config: SSHConfig,
    verifying: boolean
  ): T {
    const offered = algorithms.serverHostKey
    if (!verifying || this.hostKeyService === undefined || offered === undefined) {
      return algorithms
    }
    const stored = this.hostKeyService.serverKeyAlgorithms(config.host, config.port)
    if (stored.length === 0) {
      return algorithms
    }
    const serverHostKey = preferStoredHostKeyTypes(offered, stored)
    logger('Host-key algorithms ordered for stored key types:', serverHostKey)
    return { ...algorithms, serverHostKey }
  }

  /**
   * Handle keyboard-interactive prompts with legacy fallback behavior.
   * Used when no onKeyboardInteractive callback is provided.
   */
  private handleFallbackResponse(
    config: SSHConfig,
    prompts: Array<{ prompt: string; echo: boolean }>,
    finish: (responses: string[]) => void
  ): void {
    if (config.password !== undefined && config.password !== '' && prompts.length > 0) {
      const responses = prompts.map(prompt => {
        if (prompt.prompt.toLowerCase().includes('password')) {
          logger('Fallback: Responding to password prompt')
          return config.password as string
        }
        logger(`Fallback: Unknown prompt (returning empty): ${prompt.prompt}`)
        return ''
      })
      finish(responses)
    } else {
      logger('Fallback: No password available for keyboard-interactive')
      finish([])
    }
  }

  /**
   * Set up the keyboard-interactive authentication handler.
   *
   * Behavior depends on configuration:
   * - If forwardAllPrompts is true (per-session or server config): all prompts are forwarded
   * - Otherwise (default): first round auto-answers if ALL prompts contain "password"
   * - Subsequent rounds are always forwarded to the callback
   * - If no callback is provided, falls back to legacy behavior
   */
  private setupKeyboardInteractiveHandler(client: SSH2Client, config: SSHConfig): void {
    let isFirstRound = true
    let connectionClosed = false
    client.once('close', () => {
      connectionClosed = true
    })
    const forwardAll = config.forwardAllPrompts === true ||
      this.deps.config.ssh.alwaysSendKeyboardInteractivePrompts === true

    client.on('keyboard-interactive', (name, instructions, instructionsLang, prompts, finish) => {
      logger('Keyboard-interactive authentication requested')
      logger('Name:', name)
      logger('Instructions:', instructions)
      logger('Prompts:', prompts.map(p => ({ prompt: p.prompt, echo: p.echo })))
      logger('Round:', isFirstRound ? 'first' : 'subsequent')
      logger('ForwardAll:', forwardAll)

      // Normalize prompts to ensure echo is always boolean
      const normalizedPrompts = prompts.map(p => ({
        prompt: p.prompt,
        echo: p.echo ?? false
      }))

      // If no callback provided, use legacy fallback behavior
      if (config.onKeyboardInteractive === undefined) {
        logger('No callback provided, using fallback behavior')
        this.handleFallbackResponse(config, normalizedPrompts, finish)
        return
      }

      // First round auto-password logic (unless forwardAll is set)
      if (isFirstRound && !forwardAll) {
        isFirstRound = false // Mark first round as consumed

        // Check if ALL prompts in first round are password prompts
        const allPasswordPrompts = normalizedPrompts.length > 0 &&
          normalizedPrompts.every(p => p.prompt.toLowerCase().includes('password'))

        if (allPasswordPrompts && config.password !== undefined && config.password !== '') {
          logger('First round: All prompts are password prompts, auto-answering')
          finish(normalizedPrompts.map(() => config.password as string))
          return
        }

        logger('First round: Non-password prompts detected, forwarding to client')
      } else {
        isFirstRound = false
        logger('Subsequent round or forwardAll mode: forwarding to client')
      }

      // Forward to client via callback (normalizedPrompts already has correct type).
      // The browser may answer after the connection has closed, or twice.
      const answer = guardLateCallback(finish, () => connectionClosed, (reason) => {
        logger('Keyboard-interactive responses dropped:', reason)
      })
      config.onKeyboardInteractive(
        { name, instructions, prompts: normalizedPrompts },
        (responses) => {
          logger('Received responses from client, count:', responses.length)
          answer(responses)
        }
      )
    })
  }

  /**
   * Connect to SSH server
   */
  async connect(config: SSHConfig): Promise<Result<SSHConnection>> {
    const baseInfo = this.connectionLogger.baseFromConfig(config)
    const validationResult = await this.validateConnectionAgainstSubnets(config, baseInfo)
    if (!validationResult.ok) {
      return err(validationResult.error)
    }
    const target = validationResult.value
    const connectHost = target.host

    return new Promise((resolve) => {
      // Shared settled guard: the connect timeout and the ready/error
      // handlers race (ssh2's internal readyTimeout matches the service
      // timer), so the first settler wins and later events become no-ops.
      let settled = false
      let timeout: ReturnType<typeof setTimeout> | undefined
      const settle = (result: Result<SSHConnection>): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        resolve(result)
      }

      // The socket opened for a name resolved already; closed here when
      // ssh2 refuses the config before taking it over
      let transport: { destroy: () => unknown } | undefined
      try {
        logger('Connecting to SSH server:', config.host, connectHost, config.port)

        const client = new SSH2Client()
        const connectionId = createConnectionId(randomUUID())

        const connection: SSHConnection = {
          id: connectionId,
          sessionId: config.sessionId,
          client,
          status: 'connecting',
          createdAt: Date.now(),
          lastActivity: Date.now(),
          host: config.host,
          port: config.port,
          username: config.username
        }

        // Ends a pending host-key prompt once the connection is gone, so the
        // verifier never calls back into a torn-down ssh2 connection
        const hostKeyAbort = new AbortController()
        const abortHostKeyPrompt = (): void => {
          hostKeyAbort.abort()
        }
        client.once('close', abortHostKeyPrompt)
        client.once('error', abortHostKeyPrompt)

        timeout = setTimeout(() => {
          if (settled) {
            return
          }
          abortHostKeyPrompt()
          endThenDestroy(client, STREAM_LIMITS.SSH_DISCONNECT_GRACE_MS)
          // Defense-in-depth: a racing ready handler must never leave an
          // abandoned connection in the pool (usually a no-op).
          this.pool.remove(connectionId)
          this.connectionLogger.log(baseInfo, 'warn', 'error', 'SSH connection timed out', {
            connectionId,
            status: 'failure',
            reason: 'Connection timeout'
          })
          settle(err(new Error('Connection timeout')))
        }, this.connectionTimeout)

        // Create host key verifier if service is available and socket is provided
        let hostVerifier: HostVerifier | undefined
        if (
          this.hostKeyService !== undefined &&
          this.hostKeyService.isEnabled &&
          config.socket !== undefined
        ) {
          hostVerifier = createHostKeyVerifier({
            hostKeyService: this.hostKeyService,
            socket: config.socket,
            host: config.host,
            port: config.port,
            log: logger,
            signal: hostKeyAbort.signal,
          })
        }

        const { connectConfig, algorithmCapture } = this.buildConnectConfig(config, target, hostVerifier)
        transport = connectConfig.sock

        this.setupKeyboardInteractiveHandler(client, config)
        registerConnectionHandlers(
          {
            pool: this.pool,
            store: this.store,
            connectionLogger: this.connectionLogger,
            debug: logger,
            algorithmCapture,
            algorithmAudit: this.deps.config.ssh.algorithmAudit,
            captureNegotiated: this.deps.config.options.connectionInfo === true
          },
          {
            client,
            connection,
            config,
            isSettled: () => settled,
            onReady: () => settle(ok(connection)),
            onError: (error) => settle(err(error))
          }
        )

        logger('SSH2 client connect config:', {
          host: connectConfig.host,
          port: connectConfig.port,
          username: connectConfig.username,
          hasPassword: 'password' in connectConfig,
          hasPrivateKey: 'privateKey' in connectConfig,
          hasPassphrase: 'passphrase' in connectConfig,
          algorithms: connectConfig.algorithms === undefined ? 'default' : 'configured',
          readyTimeout: connectConfig.readyTimeout,
          keepaliveInterval: connectConfig.keepaliveInterval,
          keepaliveCountMax: connectConfig.keepaliveCountMax,
          tryKeyboard: connectConfig.tryKeyboard,
          algorithmCaptureEnabled: algorithmCapture !== null
        })

        client.connect(connectConfig)
      } catch (error) {
        transport?.destroy()
        logger('Failed to connect:', error)
        const failure = error instanceof Error ? error : new Error('Connection failed')
        this.connectionLogger.log(baseInfo, 'error', 'error', 'SSH connection setup failed', {
          status: 'failure',
          reason: failure.message
        })
        // settle() clears the timer: a synchronous client.connect() throw
        // previously left it dangling, firing a spurious timeout later.
        settle(err(failure))
      }
    })
  }

  private async validateConnectionAgainstSubnets(
    config: SSHConfig,
    baseInfo: ConnectionLogBase
  ): Promise<Result<ConnectTarget>> {
    const allowedSubnets = this.deps.config.ssh.allowedSubnets ?? []

    logger(`Resolving ${config.host} and checking subnet restrictions`)
    // Resolve once, within the lookup limits, and connect to what was
    // resolved: handing the name to ssh2 would resolve it again, unbounded,
    // possibly to an address that was never checked
    const validationResult = await resolveAllowedTarget(
      config.host,
      allowedSubnets,
      (hostname) => this.resolveHost(hostname, config.clientKey)
    )

    if (validationResult.ok) {
      if (validationResult.value.allowed) {
        const { connectHost, addresses } = validationResult.value
        logger(`Host ${config.host} (${connectHost}) passed subnet validation`)
        return ok(addresses === undefined ? { host: connectHost } : { host: connectHost, addresses })
      }

      const errorMessage = `Connection to host ${config.host} is not permitted`
      logger(`Host ${config.host} is not in allowed subnets: ${allowedSubnets.join(', ')}`)
      this.connectionLogger.log(
        baseInfo,
        'warn',
        'policy_block',
        'SSH connection blocked by subnet policy',
        {
          status: 'failure',
          reason: errorMessage
        }
      )
      return err(new Error(errorMessage))
    }

    logger(`Host validation failed: ${validationResult.error.message}`)
    this.connectionLogger.log(
      baseInfo,
      'error',
      'error',
      'SSH connection validation failed',
      {
        status: 'failure',
        reason: validationResult.error.message
      }
    )
    // Under allowedSubnets the client gets the same answer as for a
    // forbidden address, so it cannot tell a name that resolves from one
    // that does not. A refusal before any lookup (busy) says nothing about
    // the name and keeps its "try again" message.
    if (allowedSubnets.length > 0 && !isResolverBusy(validationResult.error)) {
      return err(new Error(`Connection to host ${config.host} is not permitted`))
    }
    return err(validationResult.error)
  }

  async shell(connectionId: ConnectionId, options: ShellOptions): Promise<Result<Duplex>> {
    return new Promise((resolve) => {
      try {
        const connection = this.pool.get(connectionId)
        if (connection === undefined) {
          resolve(err(new Error('Connection not found')))
          return
        }

        if (connection.status !== 'connected') {
          resolve(err(new Error('Connection not ready')))
          return
        }

        logger('Opening shell for connection:', connectionId)
        logger('Shell options provided:', {
          term: options.term,
          cols: options.cols,
          rows: options.rows,
          hasEnv: options.env !== undefined
        })

        const ptyOptions: PseudoTtyOptions = {
          term: options.term ?? 'xterm-256color',
          cols: options.cols ?? 80,
          rows: options.rows ?? 24
        }

        logger('Final shell PTY options:', {
          term: ptyOptions.term,
          cols: ptyOptions.cols,
          rows: ptyOptions.rows
        })

        // Environment variables should be passed as second parameter
        const envOptions = options.env === undefined ? {} : { env: options.env }

        logger('Shell environment options:', {
          hasEnv: options.env !== undefined,
          envKeys: options.env === undefined ? [] : Object.keys(options.env),
          env: options.env
        })

        // Pass PTY and env options as separate parameters like v1
        connection.client.shell(ptyOptions, envOptions, (error: Error | undefined, stream: ClientChannel) => {
          if (error !== undefined) {
            logger('Failed to open shell:', error)
            resolve(err(error))
            return
          }

          connection.lastActivity = Date.now()
          logger('Shell opened successfully')
          boundShellChannel(connection.client, stream)

          // Log what the stream thinks its window size is
          if ('rows' in stream && 'cols' in stream) {
            logger('Stream window size:', { rows: stream.rows, cols: stream.cols })
          }

          resolve(ok(stream))
        })

      } catch (error) {
        logger('Failed to open shell:', error)
        resolve(err(error instanceof Error ? error : new Error('Shell failed')))
      }
    })
  }

  exec(connectionId: ConnectionId, command: string): Promise<Result<ExecResult>> {
    const maxExecOutputBytes = this.deps.config.ssh.maxExecOutputBytes ?? STREAM_LIMITS.MAX_EXEC_OUTPUT_BYTES
    return executeSshCommand(
      {
        pool: this.pool,
        connectionLogger: this.connectionLogger,
        debug: logger,
        maxExecOutputBytes,
        budget: this.budgets.execOutput,
        owners: this.budgets.owners
      },
      { connectionId, command }
    )
  }


  disconnect(connectionId: ConnectionId): Promise<Result<void>> {
    try {
      const connection = this.pool.get(connectionId)
      if (connection === undefined) {
        return Promise.resolve(ok(undefined))
      }

      logger('Disconnecting:', connectionId)

      // Close SSH client: a polite end, then a hard close if the server has
      // not closed its side in time (one that stops reading never does, and
      // its connection would keep its queued data and descriptor for good)
      endThenDestroy(connection.client, STREAM_LIMITS.SSH_DISCONNECT_GRACE_MS)
      
      // Remove from pool
      this.pool.remove(connectionId)
      
      // Update store state
      this.store.dispatch(connection.sessionId, {
        type: 'CONNECTION_CLOSED',
        payload: {}
      })

      return Promise.resolve(ok(undefined))
    } catch (error) {
      logger('Failed to disconnect:', error)
      return Promise.resolve(err(error instanceof Error ? error : new Error('Disconnect failed')))
    }
  }

    getConnectionStatus(connectionId: ConnectionId): Result<SSHConnection | null> {
    const connection = this.pool.get(connectionId)
    return ok(connection ?? null)
  }

    async disconnectSession(sessionId: SessionId): Promise<void> {
    const connections = this.pool.getBySession(sessionId)
    for (const connection of connections) {
      await this.disconnect(connection.id)
    }
  }


    cleanup(): void {
    logger('Cleaning up all connections')
    this.pool.clear()
  }

}

/**
 * End an SSH client; destroy it if it has not closed within `graceMs`.
 * The timer does not keep the process alive.
 */
export function endThenDestroy(client: SSH2Client, graceMs: number): void {
  const timer = setTimeout(() => {
    destroyClient(client)
  }, graceMs)
  timer.unref()
  client.once('close', () => {
    clearTimeout(timer)
  })
  try {
    client.end()
  } catch {
    destroyClient(client)
  }
}

/**
 * Keep a shell channel's buffering within one window: a small read buffer,
 * and the connection closed when its server sends past the window.
 */
function boundShellChannel(client: SSH2Client, stream: ClientChannel): void {
  coalesceChannelInput(stream)
  limitChannelReadBuffer(stream)
  guardChannelFlow(client, stream, (overrun) => {
    logger('SSH server broke channel flow control (%s); closing the connection', overrun)
    // The stream itself is destroyed first (ssh2's own destroy() only ends
    // and closes the channel), dropping what it buffered; ssh2 then reports
    // the channel closed as soon as the connection goes, unread data or not
    Reflect.apply(Duplex.prototype.destroy, stream, [])
    destroyClient(client)
  })
}

/**
 * Destroy an SSH client and its TCP socket. ssh2's own destroy() skips a
 * socket that has already been ended, which is the one case that matters
 * here: the queue of an ended socket is only dropped by destroying it.
 */
function destroyClient(client: SSH2Client): void {
  try {
    client.destroy()
  } catch {
    // Already gone
  }
  const socket: unknown = Reflect.get(client, '_sock')
  if (typeof socket === 'object' && socket !== null) {
    const destroy: unknown = Reflect.get(socket, 'destroy')
    if (typeof destroy === 'function') {
      Reflect.apply(destroy, socket, [])
    }
  }
}
