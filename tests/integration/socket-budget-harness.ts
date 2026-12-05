// tests/integration/socket-budget-harness.ts
// A real gateway (Express, Socket.IO, real services) on a loopback port,
// plus small SSH and telnet peers built in the test, for the per-socket
// budget tests in socket-budget.vitest.ts.

import { createServer, request as httpRequest, type Server as HttpServer } from 'node:http'
import {
  createServer as createNetServer,
  type AddressInfo,
  type Server as NetServer,
  type Socket as NetSocket
} from 'node:net'
import express from 'express'
import { Server as SshServer, utils as sshUtils, type Connection, type ServerChannel } from 'ssh2'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import type { Server as IOServer, Socket as IOSocket } from 'socket.io'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { createSessionMiddleware } from '../../app/middleware/session.middleware.js'
import { EphemeralSessionStore } from '../../app/middleware/ephemeral-session-store.js'
import { configureSocketIO, configureTelnetNamespace } from '../../app/io.js'
import initSocket from '../../app/socket-v2.js'
import { createConnectionAdmission } from '../../app/socket/adapters/connection-admission.js'
import { createAppStructuredLogger } from '../../app/logger.js'
import { createServices, type CreateServicesOverrides } from '../../app/services/factory.js'
import { DEFAULTS, TELNET_DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import type { Config } from '../../app/types/config.js'
import type { Services } from '../../app/services/interfaces.js'
import { TEST_NETWORK, TEST_SESSION_SECRET_VALID, TEST_USERNAME, TEST_PASSWORD } from '../test-constants.js'

type Closer = () => Promise<void>
const closers: Closer[] = []

/** Close everything the harness started; call from afterEach */
export async function closeAll(): Promise<void> {
  for (const close of closers.splice(0).reverse()) {
    await close()
  }
}

const listen = (server: HttpServer | NetServer): Promise<number> =>
  new Promise((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve((server.address() as AddressInfo).port)
    })
  })

export interface Gateway {
  readonly url: string
  readonly io: IOServer
  readonly telnetIo: IOServer | null
  readonly services: Services
  readonly config: Config
}

const cors = (): { origin: string[]; methods: string[]; credentials: boolean } =>
  ({ origin: ['*'], methods: ['GET', 'POST'], credentials: true })

/** Start a gateway with default config, adjusted by `mutate` */
export async function startGateway(
  mutate?: (config: Config) => void,
  overrides: CreateServicesOverrides = {}
): Promise<Gateway> {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  mutate?.(config)
  config.getCorsConfig = cors
  const store = new EphemeralSessionStore({ cleanupIntervalMs: 0 })
  const sessionMiddleware = createSessionMiddleware(config, store)
  const app = express()
  app.use(sessionMiddleware)
  const server = createServer(app)
  const handle = createServices(config, overrides)
  closers.push(() => {
    handle.dispose()
    return Promise.resolve()
  })
  // As app.ts wires it: one admission for the SSH and telnet servers
  const ioDeps = {
    admission: createConnectionAdmission({
      ledger: handle.services.connections,
      http: config.http,
      logger: createAppStructuredLogger({ config }),
      preLoginRoom: () => handle.services.preLogin?.hasRoom() ?? true,
      preLoginMakeRoom: () => handle.services.preLogin?.makeRoom() ?? false
    }),
    preLogin: handle.services.preLogin
  }
  const io = configureSocketIO(server, sessionMiddleware, { getCorsConfig: cors }, ioDeps)
  initSocket(io as Parameters<typeof initSocket>[0], config, handle.services)
  const telnetIo = configureTelnetNamespace(server, sessionMiddleware, config, ioDeps)
  if (telnetIo !== null) {
    initSocket(telnetIo as Parameters<typeof initSocket>[0], config, handle.services, 'telnet')
  }
  const port = await listen(server)
  closers.push(async () => {
    await io.close()
    if (telnetIo !== null) {
      await telnetIo.close()
    }
    server.closeAllConnections()
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
    })
  })
  return {
    url: `http://${TEST_NETWORK.LOOPBACK_IP}:${port}`,
    io,
    telnetIo,
    services: handle.services,
    config
  }
}

/** The gateway's only server-side socket on a Socket.IO server */
export function onlyServerSocket(io: IOServer): IOSocket {
  const sockets = [...io.of('/').sockets.values()]
  const [socket] = sockets
  if (sockets.length !== 1 || socket === undefined) {
    throw new Error(`expected one server socket, found ${sockets.length}`)
  }
  return socket
}

/** A Socket.IO client on the WebSocket transport */
export function connectClient(
  gateway: Gateway,
  protocol: 'ssh' | 'telnet' = 'ssh',
  forwardedFor?: string
): ClientSocket {
  const client = ioClient(gateway.url, {
    path: protocol === 'telnet' ? TELNET_DEFAULTS.IO_PATH : DEFAULTS.IO_PATH,
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    // With http.trustProxy set to loopback, this is the client's address
    ...(forwardedFor === undefined ? {} : { extraHeaders: { 'X-Forwarded-For': forwardedFor } })
  })
  closers.push(() => {
    client.disconnect()
    return Promise.resolve()
  })
  return client
}

interface AuthResult {
  action?: string
  success?: boolean
  message?: string
}

/** Resolve with the next auth_result on the client */
export function nextAuthResult(client: ClientSocket): Promise<AuthResult> {
  return new Promise((resolve) => {
    const handler = (payload: AuthResult): void => {
      if (payload.action === 'auth_result') {
        client.off(SOCKET_EVENTS.AUTHENTICATION, handler)
        resolve(payload)
      }
    }
    client.on(SOCKET_EVENTS.AUTHENTICATION, handler)
  })
}

export interface LoginTarget {
  readonly host: string
  readonly port: number
  readonly username: string
  readonly password: string
}

/** Send authenticate and wait for its result */
export async function login(client: ClientSocket, target: LoginTarget): Promise<AuthResult> {
  const result = nextAuthResult(client)
  client.emit(SOCKET_EVENTS.AUTH, { ...target })
  return result
}

/** Collect terminal output as text */
export function collectOutput(client: ClientSocket): { text: () => string; bytes: () => number } {
  const chunks: string[] = []
  let bytes = 0
  client.on(SOCKET_EVENTS.SSH_DATA, (chunk: string | ArrayBuffer | Buffer) => {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as ArrayBuffer)
    bytes += buffer.length
    chunks.push(buffer.toString('latin1'))
    if (chunks.length > 64) {
      chunks.splice(0, chunks.length - 64)
    }
  })
  return { text: () => chunks.join(''), bytes: () => bytes }
}

// ── In-test SSH peer ─────────────────────────────────────────────────

export interface SshPeer {
  readonly port: number
  /** Connections currently open on the peer */
  openConnections(): number
  /** Shell channels opened so far */
  shells(): ServerChannel[]
}

/**
 * An SSH server that accepts TEST_USERNAME/TEST_PASSWORD and opens shells
 * whose input it never reads.
 */
export async function startNonReadingSshPeer(): Promise<SshPeer> {
  const hostKey = sshUtils.generateKeyPairSync('ed25519').private
  let open = 0
  const shells: ServerChannel[] = []
  const server = new SshServer({ hostKeys: [hostKey] }, (client) => {
    open += 1
    client.on('close', () => {
      open -= 1
    })
    client.on('error', () => undefined)
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === TEST_USERNAME && ctx.password === TEST_PASSWORD) {
        ctx.accept()
        return
      }
      ctx.reject(['password'])
    })
    client.on('session', (accept) => {
      const session = accept()
      session.on('pty', (acceptPty) => {
        acceptPty()
      })
      // window-change asks for no reply; nothing to accept
      session.on('window-change', () => undefined)
      session.on('shell', (acceptShell) => {
        // Never read: the channel window closes and the gateway must queue
        shells.push(acceptShell())
      })
    })
  })
  const port = await listen(server)
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
  )
  return { port, openConnections: () => open, shells: () => shells }
}

/**
 * An SSH server standing in for a hostile one: once the shell opens it
 * grants the gateway a channel window of almost 4 GiB, then stops reading
 * its TCP socket. ssh2 then hands every byte of input to the TCP socket
 * instead of queueing it on the channel.
 */
export async function startBigWindowSshPeer(options: { rekey?: boolean } = {}): Promise<SshPeer> {
  const hostKey = sshUtils.generateKeyPairSync('ed25519').private
  let open = 0
  const shells: ServerChannel[] = []
  const rawSockets: unknown[] = []
  const server = new SshServer({ hostKeys: [hostKey] }, (client) => {
    open += 1
    rawSockets.push(Reflect.get(client, '_sock'))
    client.on('close', () => {
      open -= 1
    })
    client.on('error', () => undefined)
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === TEST_USERNAME && ctx.password === TEST_PASSWORD) {
        ctx.accept()
        return
      }
      ctx.reject(['password'])
    })
    client.on('session', (accept) => {
      const session = accept()
      session.on('pty', (acceptPty) => {
        acceptPty()
      })
      session.on('window-change', () => undefined)
      session.on('shell', (acceptShell) => {
        const channel = acceptShell()
        shells.push(channel)
        grantHugeWindowAndStopReading(client, channel, options.rekey === true)
      })
    })
  })
  const port = await listen(server)
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        // A paused socket never sees the gateway hang up; end it here
        for (const socket of rawSockets) {
          const destroy: unknown = typeof socket === 'object' && socket !== null
            ? Reflect.get(socket, 'destroy')
            : undefined
          if (typeof destroy === 'function') {
            Reflect.apply(destroy, socket, [])
          }
        }
        server.close(() => {
          resolve()
        })
      })
  )
  return { port, openConnections: () => open, shells: () => shells }
}

const HUGE_WINDOW = 0xF0000000

function grantHugeWindowAndStopReading(client: Connection, channel: ServerChannel, rekey = false): void {
  const protocol: unknown = Reflect.get(client, '_protocol')
  const outgoing: unknown = Reflect.get(channel, 'outgoing')
  const socket: unknown = Reflect.get(client, '_sock')
  if (typeof outgoing !== 'object' || outgoing === null) {
    throw new Error('ssh2 channel has no outgoing state')
  }
  const remoteId: unknown = Reflect.get(outgoing, 'id')
  const adjust: unknown = typeof protocol === 'object' && protocol !== null
    ? Reflect.get(protocol, 'channelWindowAdjust')
    : undefined
  if (typeof adjust !== 'function' || typeof remoteId !== 'number') {
    throw new Error('ssh2 protocol cannot adjust the window')
  }
  Reflect.apply(adjust, protocol, [remoteId, HUGE_WINDOW])
  if (rekey) {
    // Start a key exchange it will never finish (it stops reading at once):
    // ssh2 on the gateway then holds every packet it sends in its own queue
    client.rekey()
  }
  setTimeout(() => {
    const pause: unknown = typeof socket === 'object' && socket !== null
      ? Reflect.get(socket, 'pause')
      : undefined
    if (typeof pause === 'function') {
      Reflect.apply(pause, socket, [])
    }
  }, rekey ? 0 : 50)
}

// ── In-test telnet peers ─────────────────────────────────────────────

export interface TelnetPeer {
  readonly port: number
  readonly sockets: NetSocket[]
}

/**
 * A TCP server standing in for a telnet peer. `onConnection` runs for each
 * connection.
 */
export async function startTelnetPeer(onConnection: (socket: NetSocket) => void): Promise<TelnetPeer> {
  const sockets: NetSocket[] = []
  const server = createNetServer((socket) => {
    sockets.push(socket)
    socket.on('error', () => undefined)
    onConnection(socket)
  })
  const port = await listen(server)
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy()
        }
        server.close(() => {
          resolve()
        })
      })
  )
  return { port, sockets }
}

// ── Raw Engine.IO long-polling client ────────────────────────────────

const RECORD_SEPARATOR = '\u001e'

/**
 * GET (or POST `body`) with node:http, sending no browser headers: a script
 * client, which the handshake check lets through without a page token
 * (fetch() would add Sec-Fetch-* headers and be treated as a browser)
 */
function plainRequest(url: string, body?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      url,
      {
        method: body === undefined ? 'GET' : 'POST',
        headers: body === undefined ? {} : { 'Content-Type': 'text/plain;charset=UTF-8' }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
        })
        res.on('end', () => {
          resolve(Buffer.concat(chunks).toString('utf8'))
        })
        res.on('error', reject)
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

/**
 * Speaks Engine.IO v4 long-polling by hand, so a test can stop polling
 * (a browser tab that stalls, or a client that never fetches its output).
 */
export class RawPollingClient {
  private sid = ''
  private binaryBytes = 0
  private binaryTail = ''
  private readonly textPackets: string[] = []

  constructor(private readonly base: string) {}

  private endpoint(): string {
    const sid = this.sid === '' ? '' : `&sid=${encodeURIComponent(this.sid)}`
    return `${this.base}${DEFAULTS.IO_PATH}/?EIO=4&transport=polling${sid}`
  }

  async open(): Promise<void> {
    const body = await plainRequest(this.endpoint())
    const handshake = JSON.parse(body.slice(1)) as { sid: string }
    this.sid = handshake.sid
    await this.send(['40'])
    await this.pollUntil((packet) => packet.startsWith('40'))
  }

  async send(packets: string[]): Promise<void> {
    await plainRequest(this.endpoint(), packets.join(RECORD_SEPARATOR))
  }

  emit(event: string, payload: unknown): Promise<void> {
    return this.send([`42${JSON.stringify([event, payload])}`])
  }

  /** One long-poll; returns the text packets and counts binary bytes */
  async poll(): Promise<string[]> {
    const body = await plainRequest(this.endpoint())
    const texts: string[] = []
    for (const packet of body.split(RECORD_SEPARATOR)) {
      if (packet.startsWith('b')) {
        const bytes = Buffer.from(packet.slice(1), 'base64')
        this.binaryBytes += bytes.length
        this.binaryTail = (this.binaryTail + bytes.toString('latin1')).slice(-4096)
      } else if (packet === '2') {
        await this.send(['3'])
      } else {
        texts.push(packet)
      }
    }
    this.textPackets.push(...texts)
    return texts
  }

  async pollUntil(match: (packet: string) => boolean, maxPolls = 200): Promise<string> {
    for (let i = 0; i < maxPolls; i++) {
      const found = (await this.poll()).find(match)
      if (found !== undefined) {
        return found
      }
    }
    throw new Error('expected packet did not arrive')
  }

  /** Poll until terminal output (binary data) contains `text` */
  async pollUntilOutput(text: string, maxPolls = 200): Promise<void> {
    for (let i = 0; i < maxPolls; i++) {
      if (this.binaryTail.includes(text)) {
        return
      }
      await this.poll()
    }
    throw new Error(`terminal output did not contain ${text}`)
  }

  async pollUntilBinary(bytes: number, maxPolls = 100_000): Promise<void> {
    for (let i = 0; i < maxPolls && this.binaryBytes < bytes; i++) {
      await this.poll()
    }
  }

  receivedBinaryBytes(): number {
    return this.binaryBytes
  }

  close(): Promise<void> {
    return this.send(['41', '1']).catch(() => undefined)
  }
}
