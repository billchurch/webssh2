// tests/fake-dns-server.ts
// A small UDP DNS server for tests: answers A and AAAA queries from a table,
// answers NXDOMAIN for names it does not know, and never answers names the
// table marks silent (a zone whose name server is down).

import { createSocket, type Socket } from 'node:dgram'
import type { AddressInfo } from 'node:net'
import { TEST_NETWORK } from './test-constants.js'

const TYPE_A = 1
const TYPE_AAAA = 28
const CLASS_IN = 1
const HEADER_BYTES = 12
const FLAGS_ANSWER = 0x81_80
const FLAGS_NXDOMAIN = 0x81_83
const FLAGS_SERVFAIL = 0x81_82
const TTL_SECONDS = 0
const NAME_POINTER = 0xc0_0c

export type FakeDnsEntry =
  | { readonly kind: 'answer'; readonly ipv4?: readonly string[]; readonly ipv6?: readonly string[]; readonly delayMs?: number }
  | { readonly kind: 'silent' }
  | { readonly kind: 'servfail' }

export interface FakeDnsServer {
  /** `127.0.0.1:port`, for Resolver#setServers */
  readonly address: string
  /** Queries received, by name */
  readonly queries: string[]
  readonly close: () => Promise<void>
}

interface Question {
  readonly id: number
  readonly name: string
  readonly type: number
  /** The question section, as received */
  readonly raw: Buffer
}

function parseQuestion(message: Buffer): Question | undefined {
  if (message.length < HEADER_BYTES) {
    return undefined
  }
  const labels: string[] = []
  let offset = HEADER_BYTES
  let length = message.readUInt8(offset)
  while (length > 0) {
    labels.push(message.subarray(offset + 1, offset + 1 + length).toString('ascii'))
    offset += length + 1
    length = message.readUInt8(offset)
  }
  const end = offset + 5
  return {
    id: message.readUInt16BE(0),
    name: labels.join('.').toLowerCase(),
    type: message.readUInt16BE(offset + 1),
    raw: message.subarray(HEADER_BYTES, end)
  }
}

function encodeAddress(type: number, address: string): Buffer {
  if (type === TYPE_A) {
    return Buffer.from(address.split('.').map((octet) => Number.parseInt(octet, 10)))
  }
  const [head = '', tail = ''] = address.split('::')
  const headParts = head === '' ? [] : head.split(':')
  const tailParts = tail === '' ? [] : tail.split(':')
  const zeros = Array.from({ length: 8 - headParts.length - tailParts.length }, () => '0')
  const out = Buffer.alloc(16)
  for (const [index, part] of [...headParts, ...zeros, ...tailParts].entries()) {
    out.writeUInt16BE(Number.parseInt(part, 16), index * 2)
  }
  return out
}

function buildResponse(question: Question, flags: number, addresses: readonly string[]): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  header.writeUInt16BE(question.id, 0)
  header.writeUInt16BE(flags, 2)
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(addresses.length, 6)
  const answers = addresses.map((address) => {
    const rdata = encodeAddress(question.type, address)
    const record = Buffer.alloc(12)
    record.writeUInt16BE(NAME_POINTER, 0)
    record.writeUInt16BE(question.type, 2)
    record.writeUInt16BE(CLASS_IN, 4)
    record.writeUInt32BE(TTL_SECONDS, 6)
    record.writeUInt16BE(rdata.length, 10)
    return Buffer.concat([record, rdata])
  })
  return Buffer.concat([header, question.raw, ...answers])
}

function respond(socket: Socket, question: Question, entry: FakeDnsEntry | undefined, port: number, host: string): void {
  if (entry?.kind === 'silent') {
    return
  }
  if (entry?.kind === 'servfail') {
    socket.send(buildResponse(question, FLAGS_SERVFAIL, []), port, host)
    return
  }
  if (entry === undefined) {
    socket.send(buildResponse(question, FLAGS_NXDOMAIN, []), port, host)
    return
  }
  const addresses = question.type === TYPE_AAAA ? (entry.ipv6 ?? []) : (entry.ipv4 ?? [])
  const reply = buildResponse(question, FLAGS_ANSWER, question.type === TYPE_A || question.type === TYPE_AAAA ? addresses : [])
  setTimeout(() => {
    socket.send(reply, port, host)
  }, entry.delayMs ?? 0)
}

/**
 * Start a server on 127.0.0.1. `lookupEntry` decides each name: an answer,
 * silence, or undefined for NXDOMAIN.
 */
export async function startFakeDnsServer(
  lookupEntry: (name: string) => FakeDnsEntry | undefined
): Promise<FakeDnsServer> {
  const socket = createSocket('udp4')
  const queries: string[] = []
  socket.on('message', (message, remote) => {
    const question = parseQuestion(message)
    if (question === undefined) {
      return
    }
    queries.push(question.name)
    respond(socket, question, lookupEntry(question.name), remote.port, remote.address)
  })
  await new Promise<void>((resolve) => {
    socket.bind(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port }: AddressInfo = socket.address()
  return {
    address: `${TEST_NETWORK.LOOPBACK_IP}:${port}`,
    queries,
    close: () =>
      new Promise<void>((resolve) => {
        socket.close(() => {
          resolve()
        })
      })
  }
}
