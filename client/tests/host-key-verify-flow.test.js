/**
 * The browser's answer to hostkey:verify. The client store decides per
 * host, not per key type: a host with a trusted key that presents a key of
 * another type gets the mismatch modal, never the unknown-key prompt. With
 * unknownKeyAction 'reject', an unknown key is refused without a prompt.
 */

import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
  url: 'https://gateway.example.test/ssh'
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.localStorage = dom.window.localStorage

const { SocketService } = await import('../client/src/services/socket.ts')
const hostKeyStore = await import('../client/src/services/host-key-store.ts')
const terminal = await import('../client/src/stores/terminal.ts')

const HOST = 'server1.example.test'
const PORT = 22
const STORED_KEY = btoa('stored-ed25519-key')
const PRESENTED_KEY = btoa('presented-rsa-key')

/** Minimal fake Socket.IO socket: records emits, lets tests inject events */
function createFakeSocket() {
  const handlers = new Map()
  const emitted = []
  return {
    on(event, handler) {
      handlers.set(event, handler)
    },
    emit(event, payload) {
      emitted.push({ event, payload })
    },
    async receive(event, payload) {
      const handler = handlers.get(event)
      assert.ok(handler, `no listener registered for ${event}`)
      await handler(payload)
    },
    emitted
  }
}

function listen() {
  const sock = createFakeSocket()
  new SocketService().setupSocketListeners(sock)
  return sock
}

const verifyRequest = (algorithm, key) => ({
  host: HOST,
  port: PORT,
  algorithm,
  key,
  fingerprint: 'SHA256:presented'
})

describe('hostkey:verify in the browser', () => {
  beforeEach(() => {
    localStorage.clear()
    terminal.setIsHostKeyPromptOpen(false)
    terminal.setIsHostKeyMismatchOpen(false)
    terminal.setIsHostKeyRejectedOpen(false)
    terminal.setHostKeyMismatchData(null)
    terminal.setHostKeyVerifyConfig({
      enabled: true,
      clientStoreEnabled: true,
      unknownKeyAction: 'prompt'
    })
  })

  it('shows a mismatch, not a prompt, when a trusted host presents a key of another type', async () => {
    hostKeyStore.store(HOST, PORT, 'ssh-ed25519', STORED_KEY)
    const sock = listen()

    await sock.receive(
      'hostkey:verify',
      verifyRequest('ssh-rsa', PRESENTED_KEY)
    )

    assert.deepEqual(sock.emitted, [
      { event: 'hostkey:verify-response', payload: { action: 'reject' } }
    ])
    assert.equal(terminal.isHostKeyPromptOpen(), false)
    assert.equal(terminal.isHostKeyMismatchOpen(), true)
    const data = terminal.hostKeyMismatchData()
    assert.equal(data.algorithm, 'ssh-rsa')
    assert.equal(data.storedAlgorithm, 'ssh-ed25519')
    assert.equal(data.source, 'client')
  })

  it('still prompts for a host with no trusted key', async () => {
    const sock = listen()

    await sock.receive(
      'hostkey:verify',
      verifyRequest('ssh-rsa', PRESENTED_KEY)
    )

    assert.deepEqual(sock.emitted, [])
    assert.equal(terminal.isHostKeyPromptOpen(), true)
  })

  it('refuses an unknown key without a prompt when unknownKeyAction is reject', async () => {
    terminal.setHostKeyVerifyConfig({
      enabled: true,
      clientStoreEnabled: true,
      unknownKeyAction: 'reject'
    })
    const sock = listen()

    await sock.receive(
      'hostkey:verify',
      verifyRequest('ssh-rsa', PRESENTED_KEY)
    )

    assert.deepEqual(sock.emitted, [
      { event: 'hostkey:verify-response', payload: { action: 'reject' } }
    ])
    assert.equal(terminal.isHostKeyPromptOpen(), false)
    assert.equal(terminal.isHostKeyRejectedOpen(), true)
  })

  it('answers trusted for a stored key, also with unknownKeyAction reject', async () => {
    terminal.setHostKeyVerifyConfig({
      enabled: true,
      clientStoreEnabled: true,
      unknownKeyAction: 'reject'
    })
    hostKeyStore.store(HOST, PORT, 'ssh-ed25519', STORED_KEY)
    const sock = listen()

    await sock.receive(
      'hostkey:verify',
      verifyRequest('ssh-ed25519', STORED_KEY)
    )

    assert.deepEqual(sock.emitted, [
      { event: 'hostkey:verify-response', payload: { action: 'trusted' } }
    ])
  })

  it("shows the server's presented fingerprint and stored key type on a server mismatch", async () => {
    const sock = listen()

    await sock.receive('hostkey:mismatch', {
      host: HOST,
      port: PORT,
      algorithm: 'ssh-rsa',
      presentedFingerprint: 'SHA256:presented',
      storedFingerprint: 'SHA256:stored',
      storedAlgorithm: 'ssh-ed25519',
      source: 'server'
    })

    const data = terminal.hostKeyMismatchData()
    assert.equal(data.fingerprint, 'SHA256:presented')
    assert.equal(data.storedFingerprint, 'SHA256:stored')
    assert.equal(data.storedAlgorithm, 'ssh-ed25519')
    assert.equal(terminal.isHostKeyMismatchOpen(), true)
  })
})
