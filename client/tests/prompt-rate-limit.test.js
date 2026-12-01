/**
 * @file Prompt rate limit and circuit breaker tests (#627)
 *
 * Runs the real prompt store. Every prompt the server sends counts toward
 * the circuit breaker, accepted or dropped: at most 5 are accepted per
 * second, the 6th to 9th are dropped, and the 10th within a second trips
 * the breaker, which shows an error, disconnects and rejects later prompts.
 */

import { describe, it, beforeEach, afterEach, mock } from 'node:test'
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
const { promptStore } = await import('../client/src/stores/prompt-store.ts')
const { PROMPT_RATE_LIMIT_MAX_PER_SECOND, PROMPT_CIRCUIT_BREAKER_THRESHOLD } =
  await import('../client/src/constants.ts')

let seq = 0
const toast = () => ({ id: `t${++seq}`, type: 'toast', title: 'Toast' })
const modal = () => ({ id: `m${++seq}`, type: 'notice', title: 'Notice' })

describe('prompt rate limit and circuit breaker', () => {
  let disconnects
  let errors
  let sock

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
    promptStore.dismissAllPrompts()
    promptStore.resetCircuitBreaker()
    disconnects = 0
    errors = []
    promptStore.setDisconnectCallback(() => {
      disconnects++
    })
    promptStore.setShowErrorCallback((message) => {
      errors.push(message)
    })
    promptStore.setResponseCallback(() => {})
  })

  afterEach(() => {
    sock?.disconnect()
    sock = undefined
    mock.timers.reset()
  })

  const sendToasts = (n) => {
    for (let i = 0; i < n; i++) promptStore.addToast(toast())
  }

  it('uses the documented limits', () => {
    assert.equal(PROMPT_RATE_LIMIT_MAX_PER_SECOND, 5)
    assert.equal(PROMPT_CIRCUIT_BREAKER_THRESHOLD, 10)
  })

  it('accepts 5 prompts within a second', () => {
    sendToasts(5)
    assert.equal(promptStore.toasts.length, 5)
    assert.equal(promptStore.isCircuitBreakerTripped(), false)
  })

  for (const n of [6, 7, 8, 9]) {
    it(`drops the extra of ${n} prompts within a second without tripping`, () => {
      sendToasts(n)
      assert.equal(promptStore.toasts.length, 5)
      assert.equal(promptStore.isCircuitBreakerTripped(), false)
      assert.equal(disconnects, 0)
      assert.deepEqual(errors, [])
    })
  }

  it('trips the breaker on the 10th prompt within a second', () => {
    sendToasts(9)
    assert.equal(promptStore.isCircuitBreakerTripped(), false)
    promptStore.addToast(toast())
    assert.equal(promptStore.isCircuitBreakerTripped(), true)
    assert.equal(disconnects, 1)
    assert.deepEqual(errors, [
      'Too many prompts received. Possible attack detected. Please reconnect.'
    ])
  })

  it('counts modal and toast prompts together', () => {
    for (let i = 0; i < 5; i++) promptStore.showPrompt(modal())
    sendToasts(5)
    assert.equal(promptStore.isCircuitBreakerTripped(), true)
    assert.equal(disconnects, 1)
  })

  it('rejects later prompts once tripped, even after the window', () => {
    sendToasts(10)
    promptStore.dismissAllPrompts()
    mock.timers.tick(5000)
    promptStore.addToast(toast())
    promptStore.showPrompt(modal())
    assert.equal(promptStore.toasts.length, 0)
    assert.equal(promptStore.activePrompt, null)
    // The error and disconnect fire once, not per rejected prompt
    assert.equal(disconnects, 1)
    assert.equal(errors.length, 1)
  })

  it('accepts prompts again after resetCircuitBreaker', () => {
    sendToasts(10)
    promptStore.dismissAllPrompts()
    promptStore.resetCircuitBreaker()
    promptStore.addToast(toast())
    assert.equal(promptStore.toasts.length, 1)
  })

  it('does not trip when prompts are spread beyond a second', () => {
    for (let i = 0; i < 20; i++) {
      promptStore.addToast(toast())
      mock.timers.tick(250)
    }
    assert.equal(promptStore.isCircuitBreakerTripped(), false)
    assert.equal(disconnects, 0)
  })

  it('closes the breaker when a new connection starts', () => {
    const service = new SocketService()
    sendToasts(10)
    assert.equal(promptStore.isCircuitBreakerTripped(), true)
    sock = service.initializeSocketConnection()
    assert.equal(promptStore.isCircuitBreakerTripped(), false)
  })

  it('keeps accepting 5 a second under a steady 8 a second', () => {
    // 8/s never trips the breaker (fewer than 10 in any second), and
    // dropped prompts don't count against the 5/s acceptance limit
    let accepted = 0
    for (let i = 0; i < 32; i++) {
      const t = toast()
      promptStore.addToast(t)
      if (promptStore.toasts.some((x) => x.id === t.id)) accepted++
      mock.timers.tick(125)
    }
    assert.equal(promptStore.isCircuitBreakerTripped(), false)
    assert.ok(accepted >= 18, `accepted ${accepted} of 32 over 4 seconds`)
  })
})
