// tests/syslog-sink.ts
// A local TCP syslog collector for tests: counts the connections it accepts
// and keeps what it receives.

import net, { type AddressInfo } from 'node:net'
import { TEST_NETWORK } from './test-constants.js'

export interface SyslogSink {
  readonly host: string
  readonly port: number
  /** Connections accepted since the sink started */
  acceptedConnections(): number
  /** Connections currently open */
  openConnections(): number
  received(): string
  close(): Promise<void>
}

export async function startSyslogSink(): Promise<SyslogSink> {
  const sockets = new Set<net.Socket>()
  let accepted = 0
  let data = ''

  const server = net.createServer((socket) => {
    accepted += 1
    sockets.add(socket)
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      data += chunk
    })
    socket.on('error', () => { /* the transport may reset the connection */ })
    socket.on('close', () => {
      sockets.delete(socket)
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo

  return {
    host: TEST_NETWORK.LOOPBACK_IP,
    port,
    acceptedConnections: () => accepted,
    openConnections: () => sockets.size,
    received: () => data,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy()
        }
        server.close(() => {
          resolve()
        })
      })
  }
}
