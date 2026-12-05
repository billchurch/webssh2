// tests/integration/telnet-negotiation-flood.vitest.ts
// A telnet peer that floods option negotiation must get each option
// answered once per state change, not one reply per request.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { SOCKET_EVENTS } from '../../app/constants/socket-events.js'
import { closeAll, connectClient, login, startGateway, startTelnetPeer } from './socket-budget-harness.js'
import { TEST_IPS, TEST_PASSWORD, TEST_TIMEOUTS, TEST_USERNAME } from '../test-constants.js'

const IAC = 0xFF
const DO = 0xFD
const WILL = 0xFB
const SB = 0xFA
const SE = 0xF0
const ECHO = 1
const TERMINAL_TYPE = 24
const NAWS = 31
const SEND = 1
const UNSUPPORTED = 99
const REPEATS = 20_000

afterEach(async () => {
  await closeAll()
})

/** Requests repeated `REPEATS` times each: DO NAWS, WILL ECHO, DO 99, TTYPE SEND */
function negotiationFlood(): Buffer {
  const one = Buffer.from([
    IAC, DO, NAWS,
    IAC, WILL, ECHO,
    IAC, DO, UNSUPPORTED,
    IAC, SB, TERMINAL_TYPE, SEND, IAC, SE
  ])
  return Buffer.concat(Array.from({ length: REPEATS }, () => one))
}

describe('telnet negotiation flood', () => {
  it('answers each option once per state change', async () => {
    let replyBytes = 0
    const peer = await startTelnetPeer((socket) => {
      socket.on('data', (chunk: Buffer) => {
        replyBytes += chunk.length
      })
      socket.write(negotiationFlood())
      socket.write('READY\r\n')
    })
    const gateway = await startGateway((config) => {
      if (config.telnet !== undefined) {
        config.telnet.enabled = true
        config.telnet.auth.loginPrompt = ''
      }
    })
    const client = connectClient(gateway, 'telnet')
    let output = ''
    client.on(SOCKET_EVENTS.SSH_DATA, (chunk: string | ArrayBuffer) => {
      output += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('latin1')
    })
    const auth = await login(client, {
      host: TEST_IPS.LOCALHOST,
      port: peer.port,
      username: TEST_USERNAME,
      password: TEST_PASSWORD
    })
    expect(auth.success).toBe(true)
    client.emit(SOCKET_EVENTS.TERMINAL, { rows: 24, cols: 80 })

    await vi.waitFor(
      () => {
        expect(output).toContain('READY')
      },
      { timeout: TEST_TIMEOUTS.network }
    )
    await new Promise((resolve) => {
      setTimeout(resolve, 200)
    })

    // Before: about 34 bytes of replies per round, 680 KB for the flood.
    // Now: the offers, one WILL/WONT/DO per option, one window size and at
    // most a few terminal-type answers.
    expect(replyBytes).toBeLessThan(1024)
    expect(client.connected).toBe(true)
    expect(peer.sockets).toHaveLength(1)
  }, TEST_TIMEOUTS.network * 2)
})
