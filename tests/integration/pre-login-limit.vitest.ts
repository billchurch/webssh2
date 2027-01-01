// tests/integration/pre-login-limit.vitest.ts
// Before a login a connection may send only small messages: one over the
// pre-login limit closes it, on WebSocket and long-polling. After a login
// the server's full message size applies again (terminal pastes need it).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { get, request } from 'node:http'
import { connect as connectTcp, type Socket as NetSocket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { CONNECTION_LIMITS, DEFAULTS } from '../../app/constants/index.js'
import {
  closeAll,
  connectClient,
  login,
  startGateway,
  startNonReadingSshPeer,
  type Gateway
} from './socket-budget-harness.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const KIB = 1024
const LIMIT = 64 * KIB
const clients: ClientSocket[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.disconnect()
  }
  await closeAll()
})

function connected(client: ClientSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    client.once('connect', () => {
      resolve()
    })
    client.once('connect_error', reject)
  })
}

function pollingClient(gateway: Gateway): ClientSocket {
  const client = ioClient(gateway.url, {
    path: DEFAULTS.IO_PATH,
    transports: ['polling'],
    reconnection: false,
    forceNew: true
  })
  clients.push(client)
  return client
}

/** A polling handshake with no browser headers; its session id */
function pollingSession(gateway: Gateway): Promise<string> {
  return new Promise((resolve, reject) => {
    get(`${gateway.url}${DEFAULTS.IO_PATH}/?EIO=4&transport=polling`, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        body += chunk
      })
      res.on('end', () => {
        resolve((JSON.parse(body.slice(1)) as { sid: string }).sid)
      })
    }).on('error', reject)
  })
}

/** Open a WebSocket upgrade of a polling session by hand, without the probe */
function openUpgradeProbe(gateway: Gateway, sid: string): Promise<NetSocket> {
  const { hostname, port } = new URL(gateway.url)
  return new Promise((resolve, reject) => {
    const socket = connectTcp(Number(port), hostname, () => {
      socket.write(
        `GET ${DEFAULTS.IO_PATH}/?EIO=4&transport=websocket&sid=${encodeURIComponent(sid)} HTTP/1.1\r\n` +
          `Host: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })
    socket.once('data', (chunk: Buffer) => {
      if (chunk.toString('latin1').startsWith('HTTP/1.1 101')) {
        resolve(socket)
      } else {
        reject(new Error(chunk.toString('latin1').split('\r\n')[0]))
      }
    })
    socket.once('error', reject)
  })
}

/** Open a WebSocket straight away (no polling session) by hand */
function openWebSocket(gateway: Gateway): Promise<NetSocket> {
  const { hostname, port } = new URL(gateway.url)
  return new Promise((resolve, reject) => {
    const socket = connectTcp(Number(port), hostname, () => {
      socket.setNoDelay(true)
      socket.write(
        `GET ${DEFAULTS.IO_PATH}/?EIO=4&transport=websocket HTTP/1.1\r\n` +
          `Host: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })
    socket.once('data', (chunk: Buffer) => {
      if (chunk.toString('latin1').startsWith('HTTP/1.1 101')) {
        resolve(socket)
      } else {
        reject(new Error(chunk.toString('latin1').split('\r\n')[0]))
      }
    })
    socket.once('error', reject)
  })
}

/** Start a long-polling POST of `bodyBytes` to a polling session by hand, headers only */
function openPollingPost(gateway: Gateway, sid: string, bodyBytes: number): Promise<NetSocket> {
  const { hostname, port } = new URL(gateway.url)
  return new Promise((resolve, reject) => {
    const socket = connectTcp(Number(port), hostname, () => {
      socket.setNoDelay(true)
      socket.write(
        `POST ${DEFAULTS.IO_PATH}/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)} HTTP/1.1\r\n` +
          `Host: ${hostname}:${port}\r\nContent-Type: text/plain;charset=UTF-8\r\n` +
          `Content-Length: ${bodyBytes}\r\n\r\n`,
        () => {
          resolve(socket)
        }
      )
    })
    socket.once('error', reject)
  })
}

/** Write `data` to `socket` one piece at a time, a turn of the event loop apart */
async function writeInPieces(socket: NetSocket, data: Buffer, pieceBytes: number, maxPieces: number): Promise<number> {
  let pieces = 0
  for (let offset = 0; offset < data.length && pieces < maxPieces && !socket.destroyed; offset += pieceBytes) {
    socket.write(data.subarray(offset, offset + pieceBytes))
    pieces++
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  return pieces
}

/** The header of a masked text frame declaring `length` bytes, and the first bytes of it */
function startOfLargeFrame(length: number, sent: number): Buffer {
  const header = Buffer.alloc(14)
  header[0] = 0x81
  header[1] = 0x80 | 127
  header.writeBigUInt64BE(BigInt(length), 2)
  randomBytes(4).copy(header, 10)
  return Buffer.concat([header, Buffer.alloc(sent, 0x20)])
}

const limited = (): Promise<Gateway> =>
  startGateway((config) => {
    config.ssh.maxPreLoginMessageBytes = LIMIT
  })

describe('message size before login', () => {
  it('closes a WebSocket connection that sends a message over the limit before login', async () => {
    const gateway = await limited()
    const client = connectClient(gateway)
    await connected(client)
    // Before: accepted up to Engine.IO's 1 MB
    client.emit(SOCKET_EVENTS.RESIZE, { junk: 'x'.repeat(LIMIT + KIB) })
    await vi.waitFor(() => {
      expect(client.connected).toBe(false)
    }, { timeout: 5000 })
    await vi.waitFor(() => {
      expect(gateway.io.engine.clientsCount).toBe(0)
    })
  }, TEST_TIMEOUTS.network)

  it('closes an upgrade probe of a polling session that starts a frame over the limit', async () => {
    const gateway = await limited()
    const sid = await pollingSession(gateway)
    const probe = await openUpgradeProbe(gateway, sid)
    let closed = false
    probe.on('close', () => {
      closed = true
    })
    probe.on('error', () => undefined)
    // Before: the probe took frames up to Engine.IO's 1 MB and held this one
    // open, waiting for the rest
    probe.write(startOfLargeFrame(900 * KIB, KIB))
    await vi.waitFor(() => {
      expect(closed).toBe(true)
    }, { timeout: 3000 })
    probe.destroy()
  }, TEST_TIMEOUTS.network)

  it('closes an upgrade probe that sends a message in too many fragments', async () => {
    const gateway = await limited()
    const sid = await pollingSession(gateway)
    const probe = await openUpgradeProbe(gateway, sid)
    let closed = false
    probe.on('close', () => {
      closed = true
    })
    probe.on('error', () => undefined)
    // One-byte masked fragments (all-zero mask) of a message that never ends
    const fragment = (opcode: number): Buffer => Buffer.from([opcode, 0x81, 0, 0, 0, 0, 0x20])
    const allowed = CONNECTION_LIMITS.PRE_LOGIN_MAX_MESSAGE_FRAGMENTS
    probe.write(Buffer.concat(Array.from({ length: allowed }, (_, i) => fragment(i === 0 ? 1 : 0))))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(closed).toBe(false)
    probe.write(fragment(0))
    await vi.waitFor(() => {
      expect(closed).toBe(true)
    }, { timeout: 3000 })
  }, TEST_TIMEOUTS.network)

  it('destroys a closed upgrade probe whose peer never answers the close frame', async () => {
    const gateway = await limited()
    const sid = await pollingSession(gateway)
    const probe = await openUpgradeProbe(gateway, sid)
    const closed: number[] = []
    probe.on('close', () => {
      closed.push(Date.now())
    })
    probe.on('error', () => undefined)
    // Anything but the probe ping makes Engine.IO close the probe; this peer
    // never answers the close frame
    const message = Buffer.from('4hello')
    const frame = Buffer.concat([Buffer.from([0x81, 0x80 | message.length]), Buffer.alloc(4), message])
    const sentAt = Date.now()
    probe.write(frame)
    // Before: ws waited 30 s for the answer, holding what it had buffered
    await vi.waitFor(() => {
      expect(closed).toHaveLength(1)
    }, { timeout: 3000 })
    expect((closed[0] ?? Number.POSITIVE_INFINITY) - sentAt).toBeLessThan(2500)
  }, TEST_TIMEOUTS.network)

  it('closes the oldest connection without a login for a new one, never a logged-in one', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await startGateway((config) => {
      config.ssh.maxPreLoginSockets = 2
    })
    const target = { host: TEST_IPS.LOCALHOST, port: peer.port, username: TEST_USERNAME, password: TEST_PASSWORD }
    const loggedIn = connectClient(gateway)
    await connected(loggedIn)
    expect((await login(loggedIn, target)).success).toBe(true)
    const oldest = connectClient(gateway)
    await connected(oldest)
    const newer = connectClient(gateway)
    await connected(newer)
    expect(gateway.services.preLogin?.openBeforeLogin()).toBe(2)

    // Before: refused (403) for as long as the two stayed open
    const newcomer = connectClient(gateway)
    await connected(newcomer)
    await vi.waitFor(() => {
      expect(oldest.connected).toBe(false)
    })
    expect(newer.connected).toBe(true)
    expect(loggedIn.connected).toBe(true)
    expect(gateway.services.preLogin?.openBeforeLogin()).toBe(2)
    // The newcomer logs in normally
    expect((await login(newcomer, target)).success).toBe(true)
    expect(gateway.services.preLogin?.openBeforeLogin()).toBe(1)
  }, TEST_TIMEOUTS.network)

  it('drops an upgrade probe for a connection that is already being upgraded at once', async () => {
    const gateway = await limited()
    const sid = await pollingSession(gateway)
    // A second probe while the first is still being tried is refused too
    const first = await openUpgradeProbe(gateway, sid)
    first.on('error', () => undefined)
    const opened = Date.now()
    const second = await openUpgradeProbe(gateway, sid)
    const closedAt = await new Promise<number>((resolve) => {
      second.on('close', () => {
        resolve(Date.now())
      })
      second.on('error', () => undefined)
    })
    // Before: a graceful close that held the socket until its 1 s timeout
    expect(closedAt - opened).toBeLessThan(500)
    first.destroy()
  }, TEST_TIMEOUTS.network)

  it('closes a replaced connection at once, also with output it has not fetched', async () => {
    const gateway = await startGateway((config) => {
      config.ssh.maxPreLoginSockets = 1
    })
    // A long-polling session that sends CONNECT and never fetches the answer
    const sid = await pollingSession(gateway)
    await new Promise<void>((resolve, reject) => {
      const { hostname, port } = new URL(gateway.url)
      const req = request(
        { host: hostname, port, method: 'POST', path: `${DEFAULTS.IO_PATH}/?EIO=4&transport=polling&sid=${sid}` },
        (res) => {
          res.resume()
          res.on('end', resolve)
        }
      )
      req.on('error', reject)
      req.end('40')
    })
    expect(gateway.io.engine.clientsCount).toBe(1)

    const newcomer = connectClient(gateway)
    await connected(newcomer)
    // Before: the replaced session waited for its client to fetch what was
    // queued, kept its place in Engine.IO and took upgrade probes meanwhile
    await vi.waitFor(() => {
      expect(gateway.io.engine.clientsCount).toBe(1)
    }, { timeout: 1000 })
  }, TEST_TIMEOUTS.network)

  it('closes a connection whose message arrives one byte per segment before login', async () => {
    const gateway = await limited()
    const socket = await openWebSocket(gateway)
    let closed = false
    socket.on('close', () => {
      closed = true
    })
    socket.on('error', () => undefined)
    // A frame under the size limit, its payload one byte per write
    socket.write(startOfLargeFrame(60 * KIB, 0))
    const sent = await writeInPieces(socket, Buffer.alloc(60 * KIB, 0x20), 1, 2000)
    await vi.waitFor(() => {
      expect(closed).toBe(true)
    }, { timeout: 3000 })
    // Before: every byte was held as its own Buffer until the frame ended
    expect(sent).toBeLessThan(2000)
  }, TEST_TIMEOUTS.network)

  it('closes a long-polling request whose body arrives one byte per segment before login', async () => {
    const gateway = await limited()
    const sid = await pollingSession(gateway)
    const post = await openPollingPost(gateway, sid, 60 * KIB)
    let closed = false
    post.on('close', () => {
      closed = true
    })
    post.on('error', () => undefined)
    // A body under the size limit, one byte per write
    const sent = await writeInPieces(post, Buffer.alloc(60 * KIB, 0x20), 1, 2000)
    await vi.waitFor(() => {
      expect(closed).toBe(true)
    }, { timeout: 3000 })
    // Each read is held until the body ends: refused past the pre-login read limit
    expect(sent).toBeLessThan(2000)
  }, TEST_TIMEOUTS.network)

  it('takes a 900 KB message in full-size segments after login', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await limited()
    const client = connectClient(gateway)
    await connected(client)
    expect((await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })).success).toBe(true)

    const resized: unknown[] = []
    // The raw TCP socket under the client's WebSocket: one frame by hand
    const ws: unknown = Reflect.get(client.io.engine.transport, 'ws')
    const tcp = Reflect.get(ws as object, '_socket') as NetSocket
    tcp.setNoDelay(true)
    const payload = Buffer.from(`42["${SOCKET_EVENTS.RESIZE}",{"rows":24,"cols":80,"junk":"${'x'.repeat(900_000)}"}]`)
    const header = Buffer.alloc(14)
    header[0] = 0x81
    header[1] = 0x80 | 127
    header.writeBigUInt64BE(BigInt(payload.length), 2)
    const frame = Buffer.concat([header, payload])
    // MSS 1448: about 622 segments
    await writeInPieces(tcp, frame, 1448, 10_000)
    client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => resized.push(message))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(client.connected).toBe(true)
    expect(resized).toEqual([])
  }, TEST_TIMEOUTS.network)

  it('refuses a long-polling message over the limit before login', async () => {
    const gateway = await limited()
    const client = pollingClient(gateway)
    await connected(client)
    client.emit(SOCKET_EVENTS.RESIZE, { junk: 'x'.repeat(LIMIT + KIB) })
    await vi.waitFor(() => {
      expect(client.connected).toBe(false)
    }, { timeout: 5000 })
  }, TEST_TIMEOUTS.network)

  it('keeps a connection that sends only small messages', async () => {
    const gateway = await limited()
    const client = connectClient(gateway)
    await connected(client)
    client.emit(SOCKET_EVENTS.RESIZE, { junk: 'x'.repeat(LIMIT - KIB) })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(client.connected).toBe(true)
  }, TEST_TIMEOUTS.network)

  it('allows the full message size once logged in', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await limited()
    const client = connectClient(gateway)
    await connected(client)
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    client.emit(SOCKET_EVENTS.RESIZE, { junk: 'x'.repeat(512 * KIB) })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(client.connected).toBe(true)
  }, TEST_TIMEOUTS.network)

  it('allows the full message size over long-polling once logged in', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await limited()
    const client = pollingClient(gateway)
    await connected(client)
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)
    expect(client.io.engine.transport.name).toBe('polling')

    client.emit(SOCKET_EVENTS.RESIZE, { junk: 'x'.repeat(512 * KIB) })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(client.connected).toBe(true)
  }, TEST_TIMEOUTS.network)

  it('allows the full message size on a WebSocket upgraded to after login over polling', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await limited()
    const client = ioClient(gateway.url, {
      path: DEFAULTS.IO_PATH,
      transports: ['polling'],
      reconnection: false,
      forceNew: true
    })
    clients.push(client)
    await connected(client)
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)

    // Upgrade now, after the login
    const engine = client.io.engine
    engine.transports = ['polling', 'websocket']
    Reflect.apply(Reflect.get(engine, '_probe') as (name: string) => void, engine, ['websocket'])
    await vi.waitFor(() => {
      expect(engine.transport.name).toBe('websocket')
    }, { timeout: 5000 })
    client.emit(SOCKET_EVENTS.RESIZE, { junk: 'x'.repeat(512 * KIB) })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(client.connected).toBe(true)
  }, TEST_TIMEOUTS.network)
})
