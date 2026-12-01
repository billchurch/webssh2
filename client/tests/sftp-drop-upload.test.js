/**
 * A dropped file whose upload fails must not leave an unhandled promise
 * rejection: sftpStore.handleDrop() handles the rejection that uploadFile()
 * rethrows, and the failed transfer stays in the list with its error.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

await register('./tests/solid-browser-loader.mjs', pathToFileURL('./'))
await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
  url: 'http://localhost/'
})
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.localStorage = dom.window.localStorage

const { setSocket } = await import('../client/src/services/socket.ts')
const { sftpStore } = await import('../client/src/stores/sftp-store.ts')

describe('sftpStore.handleDrop', () => {
  it('handles a failed upload without an unhandled rejection', async (t) => {
    const unhandled = []
    const onUnhandled = (reason) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    t.after(() => {
      process.off('unhandledRejection', onUnhandled)
      sftpStore.reset()
    })

    // No socket: sftpService.uploadFile rejects with "Not connected"
    setSocket(null)
    sftpStore.handleDrop([new File(['x'], 'dropped.txt')])

    // Let the rejection settle and any unhandledRejection fire
    await new Promise((resolve) => setTimeout(resolve, 20))

    assert.deepEqual(unhandled, [])
    const [transfer] = sftpStore.state.transfers
    assert.equal(transfer?.fileName, 'dropped.txt')
    assert.equal(transfer?.status, 'failed')
    assert.equal(transfer?.error, 'Not connected')
  })
})
