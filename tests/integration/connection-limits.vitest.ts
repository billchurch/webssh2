// tests/integration/connection-limits.vitest.ts
// Open Socket.IO connections are capped per client address and in total:
// a handshake past either cap is refused before a connection exists, and a
// slot is free again once a connection closes.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { get } from 'node:http'
import type { Socket as ClientSocket } from 'socket.io-client'
import { DEFAULTS } from '../../app/constants/index.js'
import { closeAll, connectClient, startGateway, type Gateway } from './socket-budget-harness.js'
import { TEST_NETWORK, TEST_TIMEOUTS } from '../test-constants.js'

afterEach(async () => {
  await closeAll()
})

type Outcome = 'connected' | 'refused'

function outcomeOf(client: ClientSocket): Promise<Outcome> {
  return new Promise((resolve) => {
    client.once('connect', () => {
      resolve('connected')
    })
    client.once('connect_error', () => {
      resolve('refused')
    })
  })
}

async function open(gateway: Gateway, forwardedFor?: string): Promise<{ client: ClientSocket; outcome: Outcome }> {
  const client = connectClient(gateway, 'ssh', forwardedFor)
  return { client, outcome: await outcomeOf(client) }
}

/** A polling handshake with no browser headers (a script client); its status */
function pollingHandshake(gateway: Gateway): Promise<number> {
  return new Promise((resolve, reject) => {
    get(`${gateway.url}${DEFAULTS.IO_PATH}/?EIO=4&transport=polling`, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    }).on('error', reject)
  })
}

const engineClients = (gateway: Gateway): number => gateway.io.engine.clientsCount

describe('connection limits', () => {
  it('refuses a client past its cap at the handshake and frees the slot on close', async () => {
    const gateway = await startGateway((config) => {
      config.ssh.maxSocketsPerClient = 3
      config.http.trustProxy = [TEST_NETWORK.LOOPBACK_IP]
    })
    const visitor = TEST_NETWORK.FORWARDED_IP
    const first = await open(gateway, visitor)
    const others = [await open(gateway, visitor), await open(gateway, visitor)]
    expect([first, ...others].every((opened) => opened.outcome === 'connected')).toBe(true)

    // Before: every handshake was accepted
    const fourth = await open(gateway, visitor)
    expect(fourth.outcome).toBe('refused')
    expect(engineClients(gateway)).toBe(3)

    first.client.disconnect()
    await vi.waitFor(() => {
      expect(gateway.services.connections.total()).toBe(2)
    })
    expect((await open(gateway, visitor)).outcome).toBe('connected')
  }, TEST_TIMEOUTS.network)

  it('does not cap a likely proxy per address when http.trustProxy is unset, but keeps the total', async () => {
    // Every visitor behind an untrusted proxy has the proxy's (loopback) address
    const gateway = await startGateway((config) => {
      config.ssh.maxSocketsPerClient = 2
      config.ssh.maxTotalSockets = 4
    })
    for (let i = 0; i < 4; i++) {
      expect((await open(gateway)).outcome).toBe('connected')
    }
    expect((await open(gateway)).outcome).toBe('refused')
    expect(engineClients(gateway)).toBe(4)
  }, TEST_TIMEOUTS.network)

  it('counts clients by the address http.trustProxy resolves', async () => {
    const gateway = await startGateway((config) => {
      config.ssh.maxSocketsPerClient = 1
      config.http.trustProxy = [TEST_NETWORK.LOOPBACK_IP]
    })
    const a = `${TEST_NETWORK.FORWARDED_IP_PREFIX}1`
    const b = `${TEST_NETWORK.FORWARDED_IP_PREFIX}2`
    expect((await open(gateway, a)).outcome).toBe('connected')
    expect((await open(gateway, b)).outcome).toBe('connected')
    expect((await open(gateway, a)).outcome).toBe('refused')
  }, TEST_TIMEOUTS.network)

  it('refuses past the total across clients, on the polling transport too', async () => {
    const gateway = await startGateway((config) => {
      config.ssh.maxTotalSockets = 4
      config.http.trustProxy = [TEST_NETWORK.LOOPBACK_IP]
    })
    for (let i = 1; i <= 4; i++) {
      expect((await open(gateway, `${TEST_NETWORK.FORWARDED_IP_PREFIX}${i}`)).outcome).toBe('connected')
    }
    expect((await open(gateway, `${TEST_NETWORK.FORWARDED_IP_PREFIX}9`)).outcome).toBe('refused')

    expect(await pollingHandshake(gateway)).toBe(403)
    expect(engineClients(gateway)).toBe(4)
  }, TEST_TIMEOUTS.network)
})
