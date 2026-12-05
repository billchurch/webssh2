// tests/unit/services/telnet/telnet-limits.vitest.ts
// Telnet bounds: subnegotiation size, one shell per connection, and
// negotiation messages towards a peer that does not read

import { afterEach, describe, expect, it } from 'vitest'
import * as net from 'node:net'
import {
  TelnetNegotiator,
  IAC,
  SB,
  SE,
  TERMINAL_TYPE,
  SEND,
  IS,
  NAWS,
  DO,
  DONT,
  WILL,
  WONT,
  ECHO
} from '../../../../app/services/telnet/telnet-negotiation.js'
import { TelnetServiceImpl, canQueueNegotiation } from '../../../../app/services/telnet/telnet-service.js'
import { TELNET_DEFAULTS } from '../../../../app/constants/core.js'
import { createSessionId } from '../../../../app/types/branded.js'
import { createMockDependencies } from '../../../test-utils.js'
import { TEST_NETWORK, TEST_TIMEOUTS } from '../../../test-constants.js'

const terminalTypeRequest = Buffer.from([IAC, SB, TERMINAL_TYPE, SEND, IAC, SE])

describe('TelnetNegotiator subnegotiation cap', () => {
  it('keeps a long unterminated subnegotiation to the cap', () => {
    const negotiator = new TelnetNegotiator('xterm', 16)
    negotiator.processInbound(Buffer.from([IAC, SB, TERMINAL_TYPE]))

    const block = Buffer.alloc(64 * 1024, 0x41)
    for (let i = 0; i < 64; i++) {
      const result = negotiator.processInbound(block)
      expect(result.cleanData).toHaveLength(0)
      expect(result.responses).toEqual([])
    }

    const internal = negotiator as unknown as { subnegBuffer: number[] }
    expect(internal.subnegBuffer.length).toBeLessThanOrEqual(16)
  })

  it('ignores an oversized subnegotiation and parses what follows', () => {
    const negotiator = new TelnetNegotiator('xterm', 16)
    const oversized = Buffer.concat([
      Buffer.from([IAC, SB, TERMINAL_TYPE, SEND]),
      Buffer.alloc(100, 0x41),
      Buffer.from([IAC, SE])
    ])

    const result = negotiator.processInbound(Buffer.concat([oversized, Buffer.from('ok'), terminalTypeRequest]))

    expect(result.cleanData.toString()).toBe('ok')
    // Only the well-formed request after it is answered
    expect(result.responses).toHaveLength(1)
    expect([...(result.responses[0] ?? [])].slice(0, 4)).toEqual([IAC, SB, TERMINAL_TYPE, IS])
  })

  it('still answers a subnegotiation within the cap', () => {
    const negotiator = new TelnetNegotiator('xterm')
    const result = negotiator.processInbound(terminalTypeRequest)
    expect(result.responses).toEqual([negotiator.encodeTerminalType()])
  })

  it('defaults the cap to TELNET_DEFAULTS.MAX_SUBNEGOTIATION_BYTES', () => {
    const negotiator = new TelnetNegotiator('xterm')
    negotiator.processInbound(Buffer.from([IAC, SB, NAWS]))
    negotiator.processInbound(Buffer.alloc(TELNET_DEFAULTS.MAX_SUBNEGOTIATION_BYTES * 4, 0x01))
    const internal = negotiator as unknown as { subnegBuffer: number[] }
    expect(internal.subnegBuffer.length).toBeLessThanOrEqual(TELNET_DEFAULTS.MAX_SUBNEGOTIATION_BYTES)
  })
})

const repeat = (bytes: number[], times: number): Buffer =>
  Buffer.concat(Array.from({ length: times }, () => Buffer.from(bytes)))

describe('TelnetNegotiator answers each option once per state change', () => {
  it('answers a repeated DO NAWS with one WILL and one window size', () => {
    const negotiator = new TelnetNegotiator('xterm')
    const { responses } = negotiator.processInbound(repeat([IAC, DO, NAWS], 1000))

    expect(responses).toEqual([Buffer.from([IAC, WILL, NAWS]), negotiator.encodeNaws(80, 24)])
  })

  it('answers DO for an option it offered with nothing but the window size', () => {
    const negotiator = new TelnetNegotiator('xterm')
    negotiator.buildProactiveOffers()
    const { responses } = negotiator.processInbound(repeat([IAC, DO, NAWS], 10))

    expect(responses).toEqual([negotiator.encodeNaws(80, 24)])
  })

  it('refuses an unsupported option once, however often it is asked', () => {
    const negotiator = new TelnetNegotiator('xterm')
    const { responses } = negotiator.processInbound(repeat([IAC, DO, 99], 1000))

    expect(responses).toEqual([Buffer.from([IAC, WONT, 99])])
  })

  it('answers WILL and WONT once each until the peer changes its mind', () => {
    const negotiator = new TelnetNegotiator('xterm')
    const first = negotiator.processInbound(repeat([IAC, WILL, ECHO], 100))
    const off = negotiator.processInbound(repeat([IAC, WONT, ECHO], 100))
    const on = negotiator.processInbound(Buffer.from([IAC, WILL, ECHO]))

    expect(first.responses).toEqual([Buffer.from([IAC, DO, ECHO])])
    expect(off.responses).toEqual([Buffer.from([IAC, DONT, ECHO])])
    expect(on.responses).toEqual([Buffer.from([IAC, DO, ECHO])])
  })

  it('answers DO again after DONT turned the option off', () => {
    const negotiator = new TelnetNegotiator('xterm')
    negotiator.processInbound(Buffer.from([IAC, DO, NAWS]))
    const off = negotiator.processInbound(repeat([IAC, DONT, NAWS], 10))
    const on = negotiator.processInbound(Buffer.from([IAC, DO, NAWS]))

    expect(off.responses).toEqual([Buffer.from([IAC, WONT, NAWS])])
    expect(on.responses).toEqual([Buffer.from([IAC, WILL, NAWS]), negotiator.encodeNaws(80, 24)])
  })

  it('answers TERMINAL-TYPE SEND a bounded number of times', () => {
    const negotiator = new TelnetNegotiator('xterm')
    const { responses } = negotiator.processInbound(
      repeat([IAC, SB, TERMINAL_TYPE, SEND, IAC, SE], 1000)
    )

    expect(responses).toHaveLength(TELNET_DEFAULTS.MAX_TERMINAL_TYPE_REPLIES)
    expect(responses[0]).toEqual(Buffer.concat([
      Buffer.from([IAC, SB, TERMINAL_TYPE, IS]),
      Buffer.from('xterm'),
      Buffer.from([IAC, SE])
    ]))
  })
})

describe('canQueueNegotiation', () => {
  it('allows messages until the pending limit', () => {
    expect(canQueueNegotiation(0, 10)).toBe(true)
    expect(canQueueNegotiation(9, 10)).toBe(true)
    expect(canQueueNegotiation(10, 10)).toBe(false)
  })
})

describe('TelnetServiceImpl.shell', () => {
  let server: net.Server | null = null

  afterEach(async () => {
    const current = server
    server = null
    if (current !== null) {
      await new Promise<void>((resolve) => {
        current.close(() => {
          resolve()
        })
      })
    }
  })

  it('opens one shell per connection', async () => {
    const peers: net.Socket[] = []
    server = net.createServer((socket) => {
      peers.push(socket)
    })
    await new Promise<void>((resolve) => {
      server?.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
        resolve()
      })
    })
    const port = (server.address() as net.AddressInfo).port
    const service = new TelnetServiceImpl(createMockDependencies())
    const connected = await service.connect({
      sessionId: createSessionId('telnet-limits'),
      host: TEST_NETWORK.LOOPBACK_IP,
      port,
      timeout: TEST_TIMEOUTS.medium
    })
    if (!connected.ok) {
      throw connected.error
    }

    const first = await service.shell(connected.value.id, {})
    const second = await service.shell(connected.value.id, {})

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(false)
    await service.disconnect(connected.value.id)
    for (const peer of peers) {
      peer.destroy()
    }
  })
})
