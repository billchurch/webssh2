// app/logging/syslog-transport.ts
// Network transport for forwarding structured logs to RFC 5424 syslog collectors

import net from 'node:net'
import tls from 'node:tls'
import { TransportBackpressureError, type ClosableLogTransport } from './stdout-transport.js'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'
import { formatSyslogMessage, type SyslogFormatterOptions } from './syslog-formatter.js'
import { createTlsCredentials, type SyslogTlsOptions, type TlsCredentials } from './syslog-tls.js'

export type { SyslogTlsOptions } from './syslog-tls.js'

const DEFAULT_BUFFER_SIZE = 1000
const DEFAULT_FLUSH_INTERVAL_MS = 1000
const DEFAULT_RECONNECT_DELAY_MS = 1000
const MAX_RECONNECT_DELAY_MS = 30000
const ERROR_REPORT_INTERVAL_MS = 30000
/** Drops are summed for this long, then always reported (never suppressed) */
export const DROP_REPORT_INTERVAL_MS = 5000
const CLOSE_GRACE_MS = 2000

export interface SyslogTransportOptions {
  readonly host?: string
  readonly port?: number
  readonly appName?: string
  readonly hostname?: string
  readonly facility?: number
  readonly enterpriseId?: number
  readonly includeJson?: boolean
  readonly bufferSize?: number
  readonly flushIntervalMs?: number
  readonly reconnectDelayMs?: number
  readonly maxReconnectDelayMs?: number
  readonly tls?: SyslogTlsOptions
  readonly socketFactory?: () => net.Socket | tls.TLSSocket
  /** Receives transport errors, at most one per 30 s; stderr by default. */
  readonly reportError?: (message: string) => void
  readonly now?: () => number
}

export interface SyslogTransportStats {
  /** Records handed to the connection, each exactly once */
  readonly sent: number
  /** Records dropped because the queue was full or the transport was closed */
  readonly dropped: number
  readonly queued: number
  readonly connected: boolean
  readonly connectAttempts: number
}

export interface SyslogTransport extends ClosableLogTransport {
  stats(): SyslogTransportStats
}

export function createSyslogTransport(options: SyslogTransportOptions): Result<SyslogTransport> {
  const validated = validateSyslogOptions(options)
  if (!validated.ok) {
    return validated
  }

  const tlsResult = createTlsCredentials(options.tls)
  if (!tlsResult.ok) {
    return tlsResult
  }

  type BaseSyslogTransportState = Omit<SyslogTransportState, 'tls' | 'socketFactory'>

  const reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS
  const baseState: BaseSyslogTransportState = {
    host: validated.value.host,
    port: validated.value.port,
    formatter: createFormatterOptions(options),
    bufferSize: options.bufferSize ?? DEFAULT_BUFFER_SIZE,
    flushIntervalMs: options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
    reconnectDelayMs,
    maxReconnectDelayMs: Math.max(
      options.maxReconnectDelayMs ?? MAX_RECONNECT_DELAY_MS,
      reconnectDelayMs
    ),
    reportError: options.reportError ?? writeToStderr,
    now: options.now ?? Date.now
  }

  const withTls: Omit<SyslogTransportState, 'socketFactory'> =
    tlsResult.value === undefined ? baseState : { ...baseState, tls: tlsResult.value }

  const state: SyslogTransportState =
    options.socketFactory === undefined
      ? withTls
      : { ...withTls, socketFactory: options.socketFactory }

  const transport = new SyslogTransportImpl(state)

  return ok(transport)
}

interface ValidatedSyslogOptions {
  readonly host: string
  readonly port: number
}

function validateSyslogOptions(
  options: SyslogTransportOptions
): Result<ValidatedSyslogOptions> {
  const host = options.host
  if (typeof host !== 'string' || host.trim() === '') {
    return err(new Error('Syslog host is required when syslog transport is enabled'))
  }

  const port = options.port
  if (typeof port !== 'number' || Number.isNaN(port)) {
    return err(new Error('Syslog port is required when syslog transport is enabled'))
  }

  return ok({ host, port })
}

interface SyslogTransportState {
  readonly host: string
  readonly port: number
  readonly formatter: SyslogFormatterOptions
  readonly bufferSize: number
  readonly flushIntervalMs: number
  readonly reconnectDelayMs: number
  readonly maxReconnectDelayMs: number
  readonly reportError: (message: string) => void
  readonly now: () => number
  readonly tls?: TlsCredentials
  readonly socketFactory?: () => net.Socket | tls.TLSSocket
}

type SyslogSocket = net.Socket | tls.TLSSocket

/**
 * One connection to the collector, shared by every logger in the process.
 *
 * - Each record leaves the queue when it is handed to `write()`: a `false`
 *   return means "buffered, wait for drain", so the record is never written
 *   twice. Records that do not fit in the queue are dropped and counted;
 *   the count reaches stderr within DROP_REPORT_INTERVAL_MS of the first
 *   drop, and at close().
 * - A lost connection is re-established only while records are waiting, at
 *   most once per back-off interval (doubling up to the maximum).
 * - `close()` writes what is queued, ends the connection and stops timers.
 */
class SyslogTransportImpl implements SyslogTransport {
  private readonly queue: string[] = []
  private socket: SyslogSocket | null = null
  private connected = false
  private waitingForDrain = false
  private closed = false
  private flushTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private dropReportTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay: number
  private connectAttempts = 0
  private sent = 0
  private dropped = 0
  private droppedSinceReport = 0
  private lastErrorReportMs: number | null = null
  private suppressedErrors = 0

  constructor(private readonly state: SyslogTransportState) {
    this.reconnectDelay = state.reconnectDelayMs
    this.ensureConnection()
  }

  publish(payload: string): Result<void> {
    if (this.closed) {
      this.countDrop()
      return err(new TransportBackpressureError('Syslog transport is closed'))
    }

    const formatted = formatSyslogMessage(payload, this.state.formatter)
    if (!formatted.ok) {
      return formatted
    }

    if (this.queue.length >= this.state.bufferSize) {
      this.countDrop()
      return err(new TransportBackpressureError('Syslog transport buffer is full'))
    }

    this.queue.push(frameMessage(formatted.value))
    this.flushQueue()
    if (this.queue.length > 0) {
      this.scheduleFlush()
    }
    return ok(undefined)
  }

  flush(): Result<void> {
    this.flushQueue()
    return ok(undefined)
  }

  close(): Result<void> {
    if (this.closed) {
      return ok(undefined)
    }
    this.closed = true
    this.clearTimers()

    const socket = this.socket
    this.socket = null
    if (socket !== null && this.connected) {
      // Writes after a false return are still buffered; end() sends them
      this.writeQueued(socket)
      socket.end()
      setTimeout(() => { socket.destroy() }, CLOSE_GRACE_MS).unref()
    } else {
      this.countDrop(this.queue.length)
      this.queue.length = 0
      socket?.destroy()
    }
    this.connected = false
    this.reportDrops()
    return ok(undefined)
  }

  stats(): SyslogTransportStats {
    return {
      sent: this.sent,
      dropped: this.dropped,
      queued: this.queue.length,
      connected: this.connected,
      connectAttempts: this.connectAttempts
    }
  }

  private countDrop(count = 1): void {
    if (count <= 0) {
      return
    }
    this.dropped += count
    this.droppedSinceReport += count
    if (this.dropReportTimer === null) {
      const timer = setTimeout(() => {
        this.dropReportTimer = null
        this.reportDrops()
      }, DROP_REPORT_INTERVAL_MS)
      timer.unref()
      this.dropReportTimer = timer
    }
  }

  private ensureConnection(): void {
    if (this.closed || this.socket !== null || this.reconnectTimer !== null) {
      return
    }

    this.connectAttempts += 1
    try {
      const factory = this.state.socketFactory
      if (factory === undefined) {
        this.bindSocket(this.openSocket(), false)
      } else {
        this.bindSocket(factory(), true)
      }
    } catch (error) {
      const reason = error instanceof Error ? error : new Error(String(error))
      this.reportError(reason.message)
      this.socket = null
      this.scheduleReconnect()
    }
  }

  private openSocket(): SyslogSocket {
    const { host, port } = this.state
    const credentials = this.state.tls
    if (credentials?.enabled !== true) {
      return net.connect({ host, port })
    }
    return tls.connect({
      host,
      port,
      rejectUnauthorized: credentials.rejectUnauthorized,
      ...(credentials.ca === undefined ? {} : { ca: credentials.ca }),
      ...(credentials.cert === undefined ? {} : { cert: credentials.cert }),
      ...(credentials.key === undefined ? {} : { key: credentials.key })
    })
  }

  private bindSocket(nextSocket: SyslogSocket, connectedAlready: boolean): void {
    this.socket = nextSocket
    this.waitingForDrain = false
    const connectEvent = nextSocket instanceof tls.TLSSocket ? 'secureConnect' : 'connect'
    nextSocket.once(connectEvent, () => { this.handleConnected(nextSocket) })
    nextSocket.on('error', (error: Error) => { this.handleSocketError(nextSocket, error) })
    nextSocket.on('close', () => { this.handleSocketGone(nextSocket) })
    nextSocket.on('drain', () => { this.handleDrain(nextSocket) })
    if (connectedAlready) {
      this.handleConnected(nextSocket)
    }
  }

  private handleConnected(connectedSocket: SyslogSocket): void {
    if (this.socket !== connectedSocket || this.connected) {
      return
    }
    this.connected = true
    this.reconnectDelay = this.state.reconnectDelayMs
    this.flushQueue()
  }

  private handleDrain(drainedSocket: SyslogSocket): void {
    if (this.socket !== drainedSocket) {
      return
    }
    this.waitingForDrain = false
    this.flushQueue()
  }

  private handleSocketError(failedSocket: SyslogSocket, error: Error): void {
    if (this.socket === failedSocket) {
      this.reportError(error.message)
    }
    this.handleSocketGone(failedSocket)
  }

  private handleSocketGone(goneSocket: SyslogSocket): void {
    if (this.socket !== goneSocket) {
      return
    }
    this.socket = null
    this.connected = false
    this.waitingForDrain = false
    goneSocket.destroy()
    if (this.queue.length > 0) {
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) {
      return
    }
    const timer = setTimeout(() => {
      this.reconnectTimer = null
      this.ensureConnection()
    }, this.reconnectDelay)
    timer.unref()
    this.reconnectTimer = timer
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.state.maxReconnectDelayMs)
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null || this.closed) {
      return
    }
    const timer = setInterval(() => {
      if (this.queue.length === 0) {
        this.clearFlushTimer()
        return
      }
      this.flushQueue()
    }, this.state.flushIntervalMs)
    timer.unref()
    this.flushTimer = timer
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer)
      this.flushTimer = null
    }
  }

  private clearTimers(): void {
    this.clearFlushTimer()
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.dropReportTimer !== null) {
      clearTimeout(this.dropReportTimer)
      this.dropReportTimer = null
    }
  }

  private flushQueue(): void {
    const socket = this.socket
    if (socket === null || !this.connected) {
      this.ensureConnection()
      return
    }
    if (this.waitingForDrain) {
      return
    }

    while (this.queue.length > 0) {
      const nextPayload = this.queue.shift()
      if (nextPayload === undefined) {
        continue
      }
      this.sent += 1
      if (!socket.write(nextPayload)) {
        this.waitingForDrain = true
        return
      }
    }
  }

  private writeQueued(socket: SyslogSocket): void {
    for (const payload of this.queue.splice(0)) {
      this.sent += 1
      socket.write(payload)
    }
  }

  private reportDrops(): void {
    if (this.droppedSinceReport === 0) {
      return
    }
    const count = this.droppedSinceReport
    this.droppedSinceReport = 0
    // Not rate-limited like reportError: a drop count must never be lost
    this.state.reportError(
      `Syslog transport dropped ${count} record(s) (${this.dropped} in total): ` +
        'queue full or transport closed'
    )
  }

  /** Writes at most one stderr line per interval, with a count of the rest. */
  private reportError(message: string): void {
    const nowMs = this.state.now()
    const last = this.lastErrorReportMs
    if (last !== null && nowMs - last < ERROR_REPORT_INTERVAL_MS) {
      this.suppressedErrors += 1
      return
    }
    const suppressed = this.suppressedErrors
    this.lastErrorReportMs = nowMs
    this.suppressedErrors = 0
    const suffix = suppressed > 0 ? ` (${suppressed} earlier message(s) suppressed)` : ''
    this.state.reportError(`Syslog transport error: ${message}${suffix}`)
  }
}

function writeToStderr(message: string): void {
  process.stderr.write(`${message}\n`)
}

function frameMessage(message: string): string {
  const byteLength = Buffer.byteLength(message, 'utf8')
  return `${byteLength} ${message}`
}

function createFormatterOptions(options: SyslogTransportOptions): SyslogFormatterOptions {
  return {
    ...(options.facility === undefined ? {} : { facility: options.facility }),
    ...(options.hostname === undefined ? {} : { hostname: options.hostname }),
    ...(options.appName === undefined ? {} : { appName: options.appName }),
    ...(options.enterpriseId === undefined ? {} : { enterpriseId: options.enterpriseId }),
    ...(options.includeJson === undefined ? {} : { includeJson: options.includeJson })
  }
}
