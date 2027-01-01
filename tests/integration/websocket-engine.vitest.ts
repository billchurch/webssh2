// tests/integration/websocket-engine.vitest.ts
// What the gateway's WebSocket server accepts from a peer that has not
// logged in, checked on raw sockets: Socket.IO's client can't send these.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect as connectTcp, type Socket as NetSocket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { CONNECTION_LIMITS, DEFAULTS } from '../../app/constants/index.js'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import {
  closeAll,
  connectClient,
  login,
  onlyServerSocket,
  startGateway,
  startNonReadingSshPeer,
  type Gateway
} from './socket-budget-harness.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const MASKED = 0x80
const OPCODE_CONTINUATION = 0x00
const OPCODE_TEXT = 0x01
const OPCODE_BINARY = 0x02
const OPCODE_CLOSE = 0x08
const OPCODE_PONG = 0x0a
const FIN = 0x80
const MAX_CONTROL_PAYLOAD = 125
const LENGTH_16_BIT = 126
const POLICY_VIOLATION = 1008
/** What one connection that has not logged in may hold (512 KiB) */
const PRE_LOGIN_BUDGET_BYTES =
  CONNECTION_LIMITS.PRE_LOGIN_WORST_MESSAGES * CONNECTION_LIMITS.MAX_PRE_LOGIN_MESSAGE_BYTES

const sockets: NetSocket[] = []

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.destroy()
  }
  await closeAll()
})

interface RawWebSocket {
  readonly socket: NetSocket
  readonly responseHead: string
}

/** Open a WebSocket by hand, offering permessage-deflate */
function openRawWebSocket(gateway: Gateway): Promise<RawWebSocket> {
  const { hostname, port } = new URL(gateway.url)
  return new Promise((resolve, reject) => {
    const socket = connectTcp(Number(port), hostname, () => {
      socket.write(
        `GET ${DEFAULTS.IO_PATH}/?EIO=4&transport=websocket HTTP/1.1\r\n` +
          `Host: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          'Sec-WebSocket-Extensions: permessage-deflate\r\n' +
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })
    sockets.push(socket)
    socket.once('data', (chunk: Buffer) => {
      resolve({ socket, responseHead: chunk.toString('latin1').split('\r\n\r\n')[0] ?? '' })
    })
    socket.once('error', reject)
  })
}

/** A masked frame (all-zero mask) with a payload of at most 125 bytes */
function smallFrame(firstByte: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([firstByte, MASKED | payload.length, 0, 0, 0, 0]), payload])
}

/** A masked frame (all-zero mask) with a payload of up to 65,535 bytes */
function frame(firstByte: number, payload: Buffer): Buffer {
  if (payload.length <= MAX_CONTROL_PAYLOAD) {
    return smallFrame(firstByte, payload)
  }
  const header = Buffer.from([firstByte, MASKED | LENGTH_16_BIT, 0, 0, 0, 0, 0, 0])
  header.writeUInt16BE(payload.length, 2)
  return Buffer.concat([header, payload])
}

/** `message` as one text message in fragments of `size` bytes; without the last one's FIN if `unfinished` */
function inFragments(message: Buffer, size: number, unfinished = false): Buffer {
  const frames: Buffer[] = []
  for (let offset = 0; offset < message.length; offset += size) {
    const opcode = offset === 0 ? OPCODE_TEXT : OPCODE_CONTINUATION
    const last = offset + size >= message.length
    frames.push(frame(last && !unfinished ? FIN | opcode : opcode, message.subarray(offset, offset + size)))
  }
  return Buffer.concat(frames)
}

/** A Socket.IO resize event of exactly `bytes` bytes */
function resizeMessage(bytes: number, rows: number): Buffer {
  const start = `42["${SOCKET_EVENTS.RESIZE}",{"rows":${rows},"cols":80,"junk":"`
  const end = '"}]'
  return Buffer.from(`${start}${'x'.repeat(bytes - start.length - end.length)}${end}`)
}

/** The next close frame's status code on a raw WebSocket */
function closeCode(socket: NetSocket): Promise<number> {
  return new Promise((resolve, reject) => {
    socket.on('data', (chunk: Buffer) => {
      const at = chunk.indexOf(Buffer.from([FIN | OPCODE_CLOSE]))
      if (at !== -1 && chunk.length >= at + 4) {
        resolve(chunk.readUInt16BE(at + 2))
      }
    })
    socket.on('error', reject)
    socket.on('close', () => {
      reject(new Error('closed without a close frame'))
    })
  })
}

/** The `ws` receivers of every connection on the gateway */
function receivers(gateway: Gateway): ReadonlyArray<{ readonly _fragments: readonly Buffer[] }> {
  const clients = Object.values(gateway.io.engine.clients as Record<string, unknown>)
  return clients.map((client) =>
    (client as { transport: { socket: { _receiver: { _fragments: Buffer[] } } } }).transport.socket._receiver
  )
}

/** Live heap and Buffer bytes after a full garbage collection */
function liveBytes(): number {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as () => void
  collect()
  const { heapUsed, arrayBuffers } = process.memoryUsage()
  return heapUsed + arrayBuffers
}

/** The fragments of the unfinished message the only connection's `ws` receiver holds */
function heldFragments(gateway: Gateway): readonly Buffer[] {
  return receivers(gateway)[0]?._fragments ?? []
}

describe('the WebSocket server before login', () => {
  it('does not negotiate permessage-deflate when a client offers it', async () => {
    const gateway = await startGateway()
    const { responseHead } = await openRawWebSocket(gateway)
    expect(responseHead).toMatch(/^HTTP\/1\.1 101/)
    expect(responseHead).not.toMatch(/sec-websocket-extensions/i)
  }, TEST_TIMEOUTS.network)

  it('holds only the bytes of an unfinished message, not the reads they came in', async () => {
    const gateway = await startGateway()
    const { socket } = await openRawWebSocket(gateway)
    const fragments = 20
    // Each one-byte fragment travels with pongs that fill the rest of the TCP read
    const pong = smallFrame(FIN | OPCODE_PONG, Buffer.alloc(MAX_CONTROL_PAYLOAD))
    const padding = Buffer.concat(Array.from({ length: 100 }, () => pong))
    for (let i = 0; i < fragments; i++) {
      const opcode = i === 0 ? OPCODE_BINARY : OPCODE_CONTINUATION
      socket.write(Buffer.concat([smallFrame(opcode, Buffer.from('a')), padding]))
    }
    await vi.waitFor(() => {
      expect(heldFragments(gateway)).toHaveLength(fragments)
    }, { timeout: 5000 })
    const backing = new Set(heldFragments(gateway).map((fragment) => fragment.buffer))
    const heldBytes = [...backing].reduce((total, buffer) => total + buffer.byteLength, 0)
    // ws before 8.23.2 kept every whole read alive (GHSA-rx28-c24h-x234)
    expect(heldBytes).toBe(fragments)
  }, TEST_TIMEOUTS.network)

  it('closes a connection that sends a message in very many fragments', async () => {
    const gateway = await startGateway()
    const { socket } = await openRawWebSocket(gateway)
    const code = closeCode(socket)
    // Before: all 16,384 (the ws default) were held, about 3.5 MiB
    socket.write(inFragments(Buffer.alloc(16_384, 'a'), 1, true))
    expect(await code).toBe(POLICY_VIOLATION)
    await vi.waitFor(() => {
      expect(gateway.io.engine.clientsCount).toBe(0)
    })
  }, TEST_TIMEOUTS.network)

  it('keeps the largest unfinished fragmented message within the pre-login budget', async () => {
    const gateway = await startGateway()
    const connections = 20
    const fragments = CONNECTION_LIMITS.PRE_LOGIN_MAX_MESSAGE_FRAGMENTS
    const size = CONNECTION_LIMITS.MAX_PRE_LOGIN_MESSAGE_BYTES / fragments
    const message = inFragments(Buffer.alloc(fragments * size, 'a'), size, true)
    const before = liveBytes()
    for (let i = 0; i < connections; i++) {
      const { socket } = await openRawWebSocket(gateway)
      socket.write(message)
    }
    await vi.waitFor(() => {
      expect(receivers(gateway).map((receiver) => receiver._fragments.length))
        .toEqual(Array.from({ length: connections }, () => fragments))
    }, { timeout: 5000 })
    // The connections' own objects, and the test's side of each, are in here too
    expect((liveBytes() - before) / connections).toBeLessThan(PRE_LOGIN_BUDGET_BYTES)
  }, TEST_TIMEOUTS.network)

  it('takes a full-size message in as many fragments as allowed', async () => {
    const gateway = await startGateway()
    const { socket } = await openRawWebSocket(gateway)
    socket.write(frame(FIN | OPCODE_TEXT, Buffer.from('40')))
    await vi.waitFor(() => {
      expect(gateway.io.of('/').sockets.size).toBe(1)
    })
    const received: unknown[] = []
    onlyServerSocket(gateway.io).onAny((event: unknown) => received.push(event))
    const bytes = CONNECTION_LIMITS.MAX_PRE_LOGIN_MESSAGE_BYTES
    const message = inFragments(resizeMessage(bytes, 24), bytes / CONNECTION_LIMITS.PRE_LOGIN_MAX_MESSAGE_FRAGMENTS)
    // Twice: the count starts again with each message
    socket.write(message)
    socket.write(message)
    await vi.waitFor(() => {
      expect(received).toEqual([SOCKET_EVENTS.RESIZE, SOCKET_EVENTS.RESIZE])
    }, { timeout: 5000 })
  }, TEST_TIMEOUTS.network)
})

describe('the WebSocket server after login', () => {
  it('takes a 900 KB message in more fragments than allowed before login', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)
    const received: unknown[] = []
    onlyServerSocket(gateway.io).onAny((event: unknown) => received.push(event))
    // The raw TCP socket under the client's WebSocket: fragments by hand
    const ws: unknown = Reflect.get(client.io.engine.transport, 'ws')
    const tcp = Reflect.get(ws as object, '_socket') as NetSocket
    tcp.write(inFragments(resizeMessage(900_000, 30), 1000))
    await vi.waitFor(() => {
      expect(received).toEqual([SOCKET_EVENTS.RESIZE])
    }, { timeout: 5000 })
    expect(client.connected).toBe(true)
  }, TEST_TIMEOUTS.network)
})
