// tests/integration/websocket-engine.vitest.ts
// What the gateway's WebSocket server accepts from a peer that has not
// logged in, checked on raw sockets: Socket.IO's client can't send these.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect as connectTcp, type Socket as NetSocket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { DEFAULTS } from '../../app/constants/index.js'
import { closeAll, startGateway, type Gateway } from './socket-budget-harness.js'
import { TEST_TIMEOUTS } from '../test-constants.js'

const MASKED = 0x80
const OPCODE_CONTINUATION = 0x00
const OPCODE_BINARY = 0x02
const OPCODE_PONG = 0x0a
const FIN = 0x80
const MAX_CONTROL_PAYLOAD = 125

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

/** The fragments of the unfinished message the only connection's `ws` receiver holds */
function heldFragments(gateway: Gateway): readonly Buffer[] {
  const [client] = Object.values(gateway.io.engine.clients as Record<string, unknown>)
  const { transport } = client as {
    transport: { socket: { _receiver: { _fragments: Buffer[] } } }
  }
  return transport.socket._receiver._fragments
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
})
