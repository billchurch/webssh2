// tests/integration/socket-budget.vitest.ts
// Per-socket budget against real peers: queued output, queued input,
// concurrent exec, repeated logins and the telnet parser stay bounded,
// while normal output and typing still work.
//
// The SSH and telnet peers that stop reading are built in the test and
// always run. The tests marked "container" need the test SSH server:
//   docker run --rm -d -p 2289:22 -e SSH_USER=testuser -e SSH_PASSWORD=testpassword \
//     ghcr.io/billchurch/ssh_test:alpine
// then ENABLE_E2E_SSH=1 npx vitest run tests/integration/socket-budget.vitest.ts
// (TEST_SSH_PORT selects another port for the container).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Socket as NetSocket } from 'node:net'
import type { Duplex } from 'node:stream'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { STREAM_LIMITS } from '../../app/constants/index.js'
import { measureQueuedOutputBytes } from '../../app/socket/socket-budget.js'
import type { Services } from '../../app/services/interfaces.js'
import {
  closeAll,
  collectOutput,
  connectClient,
  login,
  onlyServerSocket,
  RawPollingClient,
  startGateway,
  startNonReadingSshPeer,
  startTelnetPeer
} from './socket-budget-harness.js'
import {
  TEST_IPS,
  TEST_PASSWORD,
  TEST_PASSWORD_ALT,
  TEST_PORTS,
  TEST_TIMEOUTS,
  TEST_USERNAME
} from '../test-constants.js'

const IAC = 0xFF
const SB = 0xFA
const TERMINAL_TYPE = 24
const KIB = 1024
const MIB = 1024 * KIB

afterEach(async () => {
  await closeAll()
})

/** Record the largest writableLength each shell stream reaches */
function trackShellInput(services: Services, protocol: 'ssh' | 'telnet'): () => number {
  let peak = 0
  const target = protocol === 'ssh' ? services.ssh : services.telnet
  if (target === undefined) {
    throw new Error('telnet service not enabled')
  }
  const original = target.shell.bind(target)
  vi.spyOn(target, 'shell').mockImplementation(async (...args: Parameters<typeof original>) => {
    const result = await original(...args)
    if (result.ok) {
      const stream: Duplex = result.value
      const write = stream.write.bind(stream) as (chunk: unknown) => boolean
      stream.write = ((chunk: unknown) => {
        const accepted = write(chunk)
        peak = Math.max(peak, stream.writableLength)
        return accepted
      }) as Duplex['write']
    }
    return result
  })
  return () => peak
}

const disconnected = (client: ReturnType<typeof connectClient>): Promise<void> =>
  new Promise((resolve) => {
    if (client.disconnected) {
      resolve()
      return
    }
    client.once('disconnect', () => {
      resolve()
    })
  })

describe('terminal input towards a peer that stops reading', () => {
  it('SSH: caps queued input, tells the client and disconnects', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await startGateway()
    const peakInput = trackShellInput(gateway.services, 'ssh')
    const client = connectClient(gateway)
    const errors: string[] = []
    client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
      errors.push(message)
    })

    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)
    client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    await vi.waitFor(() => {
      expect(peer.shells()).toHaveLength(1)
    })

    // 32 MiB of input; the peer reads none of it
    const chunk = 'x'.repeat(512 * KIB)
    for (let i = 0; i < 64 && client.connected; i++) {
      client.emit(SOCKET_EVENTS.DATA, chunk)
    }

    await disconnected(client)
    expect(errors.some((message) => message.includes('input limit'))).toBe(true)
    expect(peakInput()).toBeLessThanOrEqual(STREAM_LIMITS.MAX_QUEUED_INPUT_BYTES)
    await vi.waitFor(() => {
      expect(peer.openConnections()).toBe(0)
    })
  }, TEST_TIMEOUTS.network)

  it('telnet: caps queued input towards a peer that never reads', async () => {
    const peer = await startTelnetPeer((socket) => {
      socket.pause()
    })
    const gateway = await startGateway((config) => {
      if (config.telnet !== undefined) {
        config.telnet.enabled = true
        config.telnet.auth.loginPrompt = ''
      }
    })
    const peakInput = trackShellInput(gateway.services, 'telnet')
    const client = connectClient(gateway, 'telnet')
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)
    client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })

    const chunk = 'x'.repeat(512 * KIB)
    // Kernel socket buffers absorb some input before the gateway queues any
    for (let i = 0; i < 128 && client.connected; i++) {
      client.emit(SOCKET_EVENTS.DATA, chunk)
    }

    await disconnected(client)
    expect(peakInput()).toBeLessThanOrEqual(STREAM_LIMITS.MAX_QUEUED_INPUT_BYTES)
  }, TEST_TIMEOUTS.network)
})

describe('repeated authenticate on one socket', () => {
  it('keeps one connection per socket and closes it on disconnect', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const target = {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    }

    for (let i = 0; i < 5; i++) {
      expect((await login(client, target)).success).toBe(true)
    }
    await vi.waitFor(() => {
      expect(peer.openConnections()).toBe(1)
    })

    client.disconnect()
    await vi.waitFor(() => {
      expect(peer.openConnections()).toBe(0)
    })
  }, TEST_TIMEOUTS.network)

  it('runs one login at a time when several arrive together', async () => {
    const peer = await startNonReadingSshPeer()
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const connectSpy = vi.spyOn(gateway.services.ssh, 'connect')
    const target = {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    }

    const first = login(client, target)
    for (let i = 0; i < 20; i++) {
      client.emit(SOCKET_EVENTS.AUTH, { ...target })
    }
    expect((await first).success).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, TEST_TIMEOUTS.SHORT_WAIT))

    expect(connectSpy).toHaveBeenCalledTimes(1)
    expect(peer.openConnections()).toBe(1)
  }, TEST_TIMEOUTS.network)
})

describe('telnet parser and shell', () => {
  it('discards an unterminated subnegotiation instead of buffering it', async () => {
    let sent = 0
    const peer = await startTelnetPeer((socket: NetSocket) => {
      socket.write(Buffer.from([IAC, SB, TERMINAL_TYPE]))
      const block = Buffer.alloc(256 * KIB, 0x41)
      const pump = (): void => {
        while (sent < 64 * MIB && !socket.destroyed) {
          sent += block.length
          if (!socket.write(block)) {
            socket.once('drain', pump)
            return
          }
        }
        socket.end()
      }
      pump()
    })
    const gateway = await startGateway((config) => {
      if (config.telnet !== undefined) {
        config.telnet.enabled = true
        config.telnet.auth.loginPrompt = ''
      }
    })
    const client = connectClient(gateway, 'telnet')
    const output = collectOutput(client)
    const before = process.memoryUsage().heapUsed
    expect((await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })).success).toBe(true)
    client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })

    await vi.waitFor(() => {
      expect(sent).toBeGreaterThanOrEqual(64 * MIB)
    }, { timeout: TEST_TIMEOUTS.network })
    await disconnected(client)

    // Nothing inside the subnegotiation reaches the terminal or stays in memory
    expect(output.bytes()).toBe(0)
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(32 * MIB)
  }, TEST_TIMEOUTS.network * 2)

  it('opens one shell per connection however often terminal is sent', async () => {
    const peer = await startTelnetPeer((socket: NetSocket) => {
      socket.on('data', () => undefined)
      setTimeout(() => {
        socket.write('hello\r\n')
      }, TEST_TIMEOUTS.SHORT_WAIT)
    })
    const gateway = await startGateway((config) => {
      if (config.telnet !== undefined) {
        config.telnet.enabled = true
        config.telnet.auth.loginPrompt = ''
      }
    })
    const client = connectClient(gateway, 'telnet')
    const output = collectOutput(client)
    expect((await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })).success).toBe(true)

    for (let i = 0; i < 50; i++) {
      client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    }
    await vi.waitFor(() => {
      expect(output.text()).toContain('hello')
    })
    await new Promise((resolve) => setTimeout(resolve, TEST_TIMEOUTS.SHORT_WAIT))
    expect(output.text().split('hello')).toHaveLength(2)
  }, TEST_TIMEOUTS.network)
})

const containerTarget = {
  host: TEST_IPS.LOCALHOST,
  port: TEST_PORTS.sshServer,
  username: TEST_USERNAME,
  password: TEST_PASSWORD_ALT
}

describe.runIf(process.env['ENABLE_E2E_SSH'] === '1')('against the test SSH server (container)', () => {
  it('long-polling client that stops polling: queued output stays at the high-water mark', async () => {
    const gateway = await startGateway()
    const poller = new RawPollingClient(gateway.url)
    await poller.open()
    await poller.emit(SOCKET_EVENTS.AUTH, containerTarget)
    await poller.pollUntil((packet) => packet.includes('"auth_result"') && packet.includes('"success":true'))
    await poller.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    await poller.pollUntilOutput('$ ')

    const total = 16 * MIB
    await poller.emit(SOCKET_EVENTS.DATA, `head -c ${total} /dev/zero | tr '\\0' A; echo; echo DONE\n`)

    // Stop polling; sample what the gateway queues for this client
    let peak = 0
    const serverSocket = onlyServerSocket(gateway.io)
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      peak = Math.max(peak, measureQueuedOutputBytes(serverSocket.conn) ?? 0)
    }
    console.info('polling: peak queued output while not polling', peak)
    expect(peak).toBeLessThan(512 * KIB)

    // Polling again delivers everything: large output still streams
    await poller.pollUntilBinary(total)
    expect(poller.receivedBinaryBytes()).toBeGreaterThanOrEqual(total)
    await poller.close()
  }, TEST_TIMEOUTS.network * 4)

  it('WebSocket: large output streams and typing works', async () => {
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const output = collectOutput(client)
    expect((await login(client, containerTarget)).success).toBe(true)
    client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    await vi.waitFor(() => {
      expect(output.text()).toContain('$ ')
    }, { timeout: TEST_TIMEOUTS.long })

    client.emit(SOCKET_EVENTS.DATA, 'echo typed-$((40+2))\n')
    await vi.waitFor(() => {
      expect(output.text()).toContain('typed-42')
    }, { timeout: TEST_TIMEOUTS.long })

    const total = 8 * MIB
    client.emit(SOCKET_EVENTS.DATA, `head -c ${total} /dev/zero | tr '\\0' A; echo; echo END-$((1+1))\n`)
    await vi.waitFor(() => {
      expect(output.text()).toContain('END-2')
    }, { timeout: TEST_TIMEOUTS.network * 2 })
    expect(output.bytes()).toBeGreaterThanOrEqual(total)
  }, TEST_TIMEOUTS.network * 3)

  it('caps concurrent exec per socket and frees slots when commands finish', async () => {
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const errors: string[] = []
    client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
      errors.push(message)
    })
    const output = collectOutput(client)
    expect((await login(client, containerTarget)).success).toBe(true)

    for (let i = 0; i < 20; i++) {
      client.emit(SOCKET_EVENTS.EXEC, { command: `sleep 1; echo exec-${i}-done` })
    }
    await vi.waitFor(() => {
      expect(output.text().match(/exec-\d+-done/g) ?? []).toHaveLength(STREAM_LIMITS.MAX_CONCURRENT_EXECS)
    }, { timeout: TEST_TIMEOUTS.long })
    expect(errors.filter((m) => m.includes('Too many exec'))).toHaveLength(20 - STREAM_LIMITS.MAX_CONCURRENT_EXECS)

    // Slots are free again once output has been delivered
    await vi.waitFor(() => {
      client.emit(SOCKET_EVENTS.EXEC, { command: 'echo again-$((2*3))' })
      expect(output.text()).toContain('again-6')
    }, { timeout: TEST_TIMEOUTS.long, interval: TEST_TIMEOUTS.short })
  }, TEST_TIMEOUTS.network)

  it('re-authenticating closes the previous SSH connection', async () => {
    const gateway = await startGateway()
    const client = connectClient(gateway)
    const ids: string[] = []
    const original = gateway.services.ssh.connect.bind(gateway.services.ssh)
    vi.spyOn(gateway.services.ssh, 'connect').mockImplementation(async (config) => {
      const result = await original(config)
      if (result.ok) {
        ids.push(result.value.id)
      }
      return result
    })

    for (let i = 0; i < 3; i++) {
      expect((await login(client, containerTarget)).success).toBe(true)
    }
    const open = (): string[] =>
      ids.filter((id) => {
        const status = gateway.services.ssh.getConnectionStatus(id as Parameters<Services['ssh']['getConnectionStatus']>[0])
        return status.ok && status.value !== null
      })
    await vi.waitFor(() => {
      expect(open()).toEqual([ids[2]])
    })

    client.disconnect()
    await vi.waitFor(() => {
      expect(open()).toEqual([])
    })
  }, TEST_TIMEOUTS.network)

  it('pastes, typing one key at a time, and SFTP upload and download still work', async () => {
    const gateway = await startGateway((config) => {
      if (config.ssh.sftp !== undefined) {
        config.ssh.sftp.enabled = true
      }
    })
    const client = connectClient(gateway)
    const errors: string[] = []
    client.on(SOCKET_EVENTS.SSH_ERROR, (message: string) => {
      errors.push(message)
    })
    const output = collectOutput(client)
    expect((await login(client, containerTarget)).success).toBe(true)
    client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })
    await vi.waitFor(() => {
      expect(output.text()).toContain('$ ')
    }, { timeout: TEST_TIMEOUTS.long })

    // Keys one event at a time, as a person types
    for (const key of 'echo key-$((6*7))\n') {
      client.emit(SOCKET_EVENTS.DATA, key)
    }
    await vi.waitFor(() => {
      expect(output.text()).toContain('key-42')
    }, { timeout: TEST_TIMEOUTS.long })

    // A 3 MiB paste sent at once in 64 KiB events, counted by the shell
    const paste = 3 * MIB
    client.emit(SOCKET_EVENTS.DATA, `stty -echo -icanon; head -c ${paste} | wc -c; stty sane\n`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const piece = 'p'.repeat(64 * KIB)
    for (let sent = 0; sent < paste; sent += piece.length) {
      client.emit(SOCKET_EVENTS.DATA, piece)
    }
    await vi.waitFor(() => {
      expect(output.text()).toContain(String(paste))
    }, { timeout: TEST_TIMEOUTS.network })

    // SFTP: upload a file, then download it and compare
    const content = Buffer.alloc(256 * KIB, 0x5A)
    const remotePath = `/tmp/v4mm-roundtrip-${Date.now()}.bin`
    const ready = new Promise<{ transferId: string; chunkSize: number }>((resolve) => {
      client.once(SOCKET_EVENTS.SFTP_UPLOAD_READY, resolve)
    })
    client.emit(SOCKET_EVENTS.SFTP_UPLOAD_START, {
      transferId: 'up-1',
      remotePath,
      fileName: 'roundtrip.bin',
      fileSize: content.length
    })
    const { transferId, chunkSize } = await ready
    const chunks = Math.ceil(content.length / chunkSize)
    for (let index = 0; index < chunks; index++) {
      const acked = new Promise((resolve) => {
        client.once(SOCKET_EVENTS.SFTP_UPLOAD_ACK, resolve)
      })
      client.emit(SOCKET_EVENTS.SFTP_UPLOAD_CHUNK, {
        transferId,
        chunkIndex: index,
        data: content.subarray(index * chunkSize, (index + 1) * chunkSize).toString('base64'),
        isLast: index === chunks - 1
      })
      await acked
    }

    const received: Buffer[] = []
    const done = new Promise<void>((resolve) => {
      client.on(SOCKET_EVENTS.SFTP_DOWNLOAD_CHUNK, (chunk: { data: Buffer | ArrayBuffer; isLast: boolean }) => {
        received.push(Buffer.from(chunk.data as ArrayBuffer))
        if (chunk.isLast) {
          resolve()
        }
      })
    })
    client.emit(SOCKET_EVENTS.SFTP_DOWNLOAD_START, { remotePath })
    await done
    expect(Buffer.concat(received).equals(content)).toBe(true)
    expect(errors).toEqual([])
  }, TEST_TIMEOUTS.network * 3)
})
