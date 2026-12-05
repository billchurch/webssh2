/**
 * TelnetServiceImpl - Full TelnetProtocolService implementation for telnet.
 *
 * Assembles TelnetNegotiator (IAC handling), TelnetAuthenticator
 * (expect-style login), and TelnetConnectionPool into a unified
 * service that can connect, open a shell, resize, and disconnect.
 *
 * Key difference from SSH:
 *   SSH: connect() authenticates -> shell() opens a channel
 *   Telnet: connect() establishes TCP -> shell() returns a stream
 *           that handles IAC negotiation + optional auth inline
 */

import type {
  TelnetProtocolService,
  ProtocolConnection,
  TelnetConnectionConfig,
  ShellOptions,
  ServiceDependencies,
} from '../interfaces.js'
import { type ConnectionId, createConnectionId } from '../../types/branded.js'
import { type Result, ok, err } from '../../state/types.js'
import { Duplex } from 'node:stream'
import { TelnetConnectionPool, type TelnetConnection } from './telnet-connection-pool.js'
import { TelnetNegotiator } from './telnet-negotiation.js'
import { TelnetAuthenticator, type TelnetAuthOptions } from './telnet-auth.js'
import { resolveAllowedTarget } from '../../ssh/hostname-resolver.js'
import {
  createBoundedResolver,
  isResolverBusy,
  replayLookup,
  type BoundedResolver
} from '../../ssh/bounded-resolver.js'
import { randomUUID } from 'node:crypto'
import { Socket as NetSocket } from 'node:net'
import debug from 'debug'
import { TELNET_DEFAULTS } from '../../constants/core.js'

const logger = debug('webssh2:services:telnet')

/**
 * Per-connection metadata not stored on the pool interface.
 * Tracks auth config needed to build the authenticator in shell().
 */
interface ConnectionMeta {
  config: TelnetConnectionConfig
}

// ── ShellDuplex ────────────────────────────────────────────────────────

/**
 * A proper Duplex stream for the telnet shell.
 *
 * Writable side (client -> server): forwards data to the net.Socket.
 * Readable side (server -> client): receives IAC-stripped data via pushData().
 */
class ShellDuplex extends Duplex {
  private readonly socket: NetSocket
  private needsDrain = false

  constructor(socket: NetSocket) {
    super()
    this.socket = socket
  }

  /**
   * Push data to the readable side (called by the telnet data handler).
   * Respects backpressure: if push() returns false, pauses the socket
   * until _read() is called.
   */
  pushData(chunk: Buffer): void {
    const canPush = this.push(chunk)
    if (!canPush && !this.needsDrain) {
      this.needsDrain = true
      this.socket.pause()
    }
  }

  override _write(
    chunk: Buffer,
    _encoding: string,
    callback: (error?: Error | null) => void,
  ): void {
    this.socket.write(chunk, callback)
  }

  override _read(_size: number): void {
    // Resume the socket when the consumer is ready for more data
    if (this.needsDrain) {
      this.needsDrain = false
      this.socket.resume()
    }
  }

  override _destroy(
    _error: Error | null,
    callback: (error?: Error | null) => void,
  ): void {
    callback(null)
  }
}

// ── TelnetServiceImpl ──────────────────────────────────────────────────

export class TelnetServiceImpl implements TelnetProtocolService {
  private readonly pool = new TelnetConnectionPool()
  private readonly meta = new Map<ConnectionId, ConnectionMeta>()

  private readonly resolveHost: BoundedResolver

  constructor(private readonly deps: ServiceDependencies) {
    this.resolveHost = deps.resolveHost ?? createBoundedResolver()
  }

  /**
   * Establish a TCP connection to the telnet server.
   *
   * Unlike SSH, authentication is NOT performed here. It happens
   * inside the shell stream via the optional TelnetAuthenticator.
   */
  async connect(config: TelnetConnectionConfig): Promise<Result<ProtocolConnection>> {
    // Enforce subnet restrictions before establishing the TCP connection
    const subnetResult = await this.validateSubnets(config.host, config.clientKey)
    if (!subnetResult.ok) {
      return err(subnetResult.error)
    }
    const { host: connectHost, addresses } = subnetResult.value

    const connectionId = createConnectionId(randomUUID())

    return new Promise((resolve) => {
      const socket = new NetSocket()
      let settled = false

      const settle = (result: Result<ProtocolConnection>): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        resolve(result)
      }

      const timer = setTimeout(() => {
        socket.destroy()
        settle(err(new Error('Connection timed out')))
      }, config.timeout)

      socket.on('error', (error: Error) => {
        socket.destroy()
        settle(err(error))
      })

      // connectHost is the address allowedSubnets checked; config.host stays
      // the connection's name. A name resolved once already connects to
      // those addresses without a second lookup.
      const connectOptions = addresses === undefined
        ? { host: connectHost, port: config.port }
        : { host: connectHost, port: config.port, lookup: replayLookup(addresses) }
      socket.connect(connectOptions, () => {
        if (settled) {
          return
        }
        logger('TCP connection established to %s:%d', config.host, config.port)

        // Pause the socket so data is buffered until shell() attaches listeners
        socket.pause()

        const connection: TelnetConnection = {
          id: connectionId,
          sessionId: config.sessionId,
          protocol: 'telnet',
          status: 'connected',
          createdAt: Date.now(),
          lastActivity: Date.now(),
          host: config.host,
          port: config.port,
          socket,
        }

        if (config.username !== undefined) {
          connection.username = config.username
        }

        this.pool.add(connection)
        this.meta.set(connectionId, { config })
        settle(ok(connection))
      })
    })
  }

  /**
   * Open a shell stream for an existing telnet connection.
   *
   * Returns a Duplex stream where:
   *   write() (client -> server): forwards data to net.Socket
   *   data event (server -> client): IAC-stripped, auth-processed data
   */
  shell(
    connectionId: ConnectionId,
    options: ShellOptions,
  ): Promise<Result<Duplex>> {
    const connection = this.pool.get(connectionId)
    if (connection === undefined) {
      return Promise.resolve(err(new Error('Connection not found')))
    }

    // One shell per connection: a second would stack another data handler
    if (connection.negotiator !== undefined) {
      return Promise.resolve(err(new Error('Shell already open on this connection')))
    }

    const negotiator = new TelnetNegotiator(options.term ?? 'xterm-256color')
    negotiator.setWindowSize(options.cols ?? 80, options.rows ?? 24)
    connection.negotiator = negotiator

    const socket = connection.socket
    const shellStream = new ShellDuplex(socket)

    // Build optional authenticator from stored config
    const authenticator = this.buildAuthenticator(connectionId)
    if (authenticator !== null) {
      connection.authenticator = authenticator
    }

    // ── Readable side: server -> client ──────────────────────────
    const handleSocketData = createSocketDataHandler(
      connection,
      negotiator,
      authenticator,
      shellStream,
      socket,
    )

    socket.on('data', handleSocketData)

    // Start auth timeout and settle callback if authenticator is present
    if (authenticator !== null) {
      authenticator.startTimeout((bufferedData) => {
        if (bufferedData.length > 0) {
          shellStream.pushData(bufferedData)
        }
      })
      authenticator.setOnAuthSettled((bufferedData) => {
        if (bufferedData.length > 0) {
          shellStream.pushData(bufferedData)
        }
      })
    }

    // Clean up on stream close
    const cleanup = (): void => {
      socket.removeListener('data', handleSocketData)
      if (authenticator !== null) {
        authenticator.destroy()
      }
    }

    shellStream.on('close', cleanup)
    shellStream.on('error', cleanup)
    socket.on('close', () => {
      cleanup()
      if (!shellStream.destroyed) {
        shellStream.destroy()
      }
    })
    socket.on('error', () => {
      cleanup()
      if (!shellStream.destroyed) {
        shellStream.destroy()
      }
    })

    // Send proactive option offers (WILL TERMINAL-TYPE, WILL NAWS)
    const offers = negotiator.buildProactiveOffers()
    for (const offer of offers) {
      writeNegotiation(socket, offer)
    }

    // Resume the socket now that we have data listeners attached
    socket.resume()

    return Promise.resolve(ok(shellStream))
  }

  /**
   * Resize the terminal window (send NAWS subnegotiation).
   */
  resize(connectionId: ConnectionId, rows: number, cols: number): Result<void> {
    const connection = this.pool.get(connectionId)
    if (connection === undefined) {
      return err(new Error('Connection not found'))
    }

    const negotiator = connection.negotiator
    if (negotiator === undefined) {
      return err(new Error('Negotiator not initialized (shell not opened)'))
    }

    negotiator.setWindowSize(cols, rows)
    writeNegotiation(connection.socket, negotiator.encodeNaws(cols, rows))
    return ok(undefined)
  }

  /**
   * Disconnect a telnet connection.
   */
  disconnect(connectionId: ConnectionId): Promise<Result<void>> {
    const connection = this.pool.get(connectionId)
    if (connection === undefined) {
      return Promise.resolve(ok(undefined))
    }

    logger('Disconnecting telnet connection %s', connectionId)

    if (connection.authenticator !== undefined) {
      connection.authenticator.destroy()
    }

    connection.socket.destroy()
    this.pool.remove(connectionId)
    this.meta.delete(connectionId)

    return Promise.resolve(ok(undefined))
  }

  /**
   * Get the status of a connection.
   */
  getConnectionStatus(connectionId: ConnectionId): Result<ProtocolConnection | null> {
    const connection = this.pool.get(connectionId)
    return ok(connection ?? null)
  }

  // ── Private helpers ────────────────────────────────────────────────

  /**
   * Resolve the target once, within the lookup limits, and check it against
   * the subnet restrictions. Returns where to connect: an allowed address,
   * an IP literal as given, or (without restrictions) the name with the
   * addresses it resolved to, so the socket never resolves it again.
   */
  private async validateSubnets(
    host: string,
    clientKey: string | undefined
  ): Promise<Result<{ host: string; addresses?: string[] }>> {
    const allowedSubnets = this.deps.config.telnet?.allowedSubnets ?? []

    logger('Resolving %s and checking telnet subnet restrictions', host)
    const validationResult = await resolveAllowedTarget(
      host,
      allowedSubnets,
      (hostname) => this.resolveHost(hostname, clientKey)
    )

    if (validationResult.ok) {
      if (validationResult.value.allowed) {
        const { connectHost, addresses } = validationResult.value
        logger('Host %s (%s) passed telnet subnet validation', host, connectHost)
        return ok(addresses === undefined ? { host: connectHost } : { host: connectHost, addresses })
      }

      const errorMessage = `Telnet connection to host ${host} is not permitted by subnet policy`
      logger('Host %s is not in allowed subnets: %s', host, allowedSubnets.join(', '))
      return err(new Error(errorMessage))
    }

    // Detail for the server log only. Under allowedSubnets the client gets
    // the same answer as for a forbidden address, so it cannot tell whether
    // the name resolves; a busy refusal (no lookup made) keeps its message.
    logger('Telnet host validation failed: %s', validationResult.error.message)
    if (allowedSubnets.length > 0 && !isResolverBusy(validationResult.error)) {
      return err(new Error(`Telnet connection to host ${host} is not permitted by subnet policy`))
    }
    return err(new Error(`Host validation failed: ${validationResult.error.message}`))
  }

  /**
   * Build a TelnetAuthenticator from stored config if auth options
   * (loginPrompt + username) were provided during connect().
   */
  private buildAuthenticator(connectionId: ConnectionId): TelnetAuthenticator | null {
    const meta = this.meta.get(connectionId)
    if (meta === undefined) {
      return null
    }

    const { config } = meta

    if (config.loginPrompt === undefined || config.username === undefined) {
      return null
    }

    const authOptions: TelnetAuthOptions = {
      username: config.username,
      loginPrompt: config.loginPrompt,
      expectTimeout: config.expectTimeout ?? 10000,
    }

    if (config.password !== undefined) {
      authOptions.password = config.password
    }
    if (config.passwordPrompt !== undefined) {
      authOptions.passwordPrompt = config.passwordPrompt
    }
    if (config.failurePattern !== undefined) {
      authOptions.failurePattern = config.failurePattern
    }
    if (config.onLoginResult !== undefined) {
      authOptions.onResult = config.onLoginResult
    }

    return new TelnetAuthenticator(authOptions)
  }
}

// ── Module-level helpers ─────────────────────────────────────────────

/**
 * Send a negotiation message (reply, offer, window size) unless the peer
 * already has a backlog it is not reading; such messages are dropped then,
 * since a peer that reads nothing cannot act on them.
 */
export function canQueueNegotiation(pendingBytes: number, limit: number): boolean {
  return pendingBytes < limit
}

function writeNegotiation(socket: NetSocket, message: Buffer): void {
  if (!canQueueNegotiation(socket.writableLength, TELNET_DEFAULTS.MAX_PENDING_NEGOTIATION_BYTES)) {
    logger('Peer is not reading; dropping a %d-byte negotiation message', message.length)
    return
  }
  socket.write(message)
}

/**
 * Check if authenticator has completed (authenticated or pass-through).
 */
function isAuthComplete(auth: TelnetAuthenticator): boolean {
  return auth.state === 'authenticated'
    || auth.state === 'pass-through'
    || auth.state === 'failed'
}

/**
 * Create a socket data handler that processes inbound telnet data.
 *
 * Runs data through the IAC negotiator, sends negotiation responses
 * back to the socket, and optionally processes through the authenticator
 * before pushing clean data to the shell stream.
 */
function createSocketDataHandler(
  connection: TelnetConnection,
  negotiator: TelnetNegotiator,
  authenticator: TelnetAuthenticator | null,
  shellStream: ShellDuplex,
  socket: NetSocket,
): (data: Buffer) => void {
  const handle = (data: Buffer): void => {
    connection.lastActivity = Date.now()
    const { cleanData, responses } = negotiator.processInbound(data)

    // One write for all of a packet's replies, not one per request
    if (responses.length > 0) {
      writeNegotiation(socket, responses.length === 1 ? responses[0] as Buffer : Buffer.concat(responses))
    }

    if (cleanData.length === 0) {
      return
    }

    if (authenticator !== null && !isAuthComplete(authenticator)) {
      const authResult = authenticator.processData(cleanData)
      if (authResult.writeToSocket !== null) {
        socket.write(authResult.writeToSocket)
      }
      if (authResult.forwardToClient !== null && authResult.forwardToClient.length > 0) {
        shellStream.pushData(authResult.forwardToClient)
      }
      return
    }

    shellStream.pushData(cleanData)
  }

  // A failure here ends this connection, never the process
  return (data: Buffer): void => {
    try {
      handle(data)
    } catch (error) {
      logger('Telnet data handling failed; closing the connection: %O', error)
      socket.destroy()
    }
  }
}
