/**
 * The Socket.IO handshake check in a real browser, through a reverse proxy
 * that rewrites Host to the bare host name (no port), as the shipped nginx
 * example does:
 * - the bundled client connects through the proxy and runs a command;
 * - a page on the same host but another port (same site, so the browser
 *   sends the session cookie) cannot open the socket without the page token.
 */
import { createServer, type Server } from 'node:http'
import { test, expect } from '@playwright/test'
import { TEST_CONFIG, WEB_PORT } from './constants.js'
import {
  connectAndWaitForTerminal,
  connectWithBasicAuth,
  executeAndVerifyCommand
} from './v2-helpers.js'
import { TEST_NETWORK, TEST_PORTS } from '../test-constants.js'
import { startHostRewritingProxy, type HostRewritingProxy } from '../support/host-rewriting-proxy.js'

const E2E_ENABLED = process.env.ENABLE_E2E_SSH === '1'

const PROXY_PORT = TEST_PORTS.e2eHostRewriteProxy
const SAME_SITE_PORT = TEST_PORTS.e2eSameSitePage
const PAGE_HOST = 'localhost'
const PROXY_URL = `http://${PAGE_HOST}:${PROXY_PORT}`
const SAME_SITE_URL = `http://${PAGE_HOST}:${SAME_SITE_PORT}/`
const OUTCOME_TIMEOUT = 10_000

// Speaks engine.io/Socket.IO over a raw WebSocket, like a hostile page would:
// open packet "0", then CONNECT "40" with no auth payload. The server answers
// "40{...}" (connected) or "44{...}" (CONNECT_ERROR).
const SAME_SITE_PAGE = `<!doctype html><title>pending</title><script>
const ws = new WebSocket('ws://${PAGE_HOST}:${PROXY_PORT}/ssh/socket.io/?EIO=4&transport=websocket')
ws.onmessage = (event) => {
  const data = String(event.data)
  if (data.startsWith('0')) { ws.send('40'); return }
  if (data.startsWith('40')) { document.title = 'connected'; return }
  if (data.startsWith('44')) { document.title = 'refused' }
}
ws.onerror = () => { if (document.title === 'pending') { document.title = 'refused' } }
ws.onclose = () => { if (document.title === 'pending') { document.title = 'refused' } }
</script>`

function startSameSitePage(): Promise<Server> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(SAME_SITE_PAGE)
  })
  return new Promise((resolve) => {
    server.listen(SAME_SITE_PORT, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve(server)
    })
  })
}

test.describe('Socket.IO handshake behind a Host-rewriting proxy', () => {
  // Reason: requires the e2e server and SSH container started by playwright.config.ts; opt-in only via ENABLE_E2E_SSH=1.
  test.skip(!E2E_ENABLED, 'Set ENABLE_E2E_SSH=1 to run this test')
  // One proxy and page server on fixed ports, shared by the tests: one worker
  test.describe.configure({ mode: 'serial' })

  let proxy: HostRewritingProxy | undefined
  let sameSite: Server | undefined

  test.beforeAll(async () => {
    proxy = await startHostRewritingProxy({
      listenHost: TEST_NETWORK.LOOPBACK_IP,
      listenPort: PROXY_PORT,
      upstreamHost: TEST_NETWORK.LOOPBACK_IP,
      upstreamPort: WEB_PORT,
      forwardedHost: PAGE_HOST
    })
    sameSite = await startSameSitePage()
  })

  test.afterAll(async () => {
    await proxy?.close()
    await new Promise<void>((resolve) => {
      if (sameSite === undefined) {
        resolve()
        return
      }
      sameSite.closeAllConnections()
      sameSite.close(() => {
        resolve()
      })
    })
  })

  test('anonymous page: the login form connects through the proxy', async ({ page }) => {
    await page.goto(`${PROXY_URL}/ssh/`)
    await connectAndWaitForTerminal(page, {
      host: TEST_CONFIG.sshHost,
      port: TEST_CONFIG.sshPort,
      username: TEST_CONFIG.validUsername,
      password: TEST_CONFIG.validPassword
    })
    await executeAndVerifyCommand(page, 'echo FORM_$((6*7))', 'FORM_42')
  })

  test('bundled client connects through the proxy; a same-site page is refused', async ({ page }) => {
    await connectWithBasicAuth(
      page,
      PROXY_URL,
      TEST_CONFIG.validUsername,
      TEST_CONFIG.validPassword,
      TEST_CONFIG.sshHost,
      TEST_CONFIG.sshPort
    )
    await executeAndVerifyCommand(page, 'echo HANDSHAKE_$((6*7))', 'HANDSHAKE_42')

    // Same browser context: the session cookie (with stored credentials) is
    // sent to the proxy from this same-site page.
    const attacker = await page.context().newPage()
    await attacker.goto(SAME_SITE_URL)
    await expect.poll(() => attacker.title(), { timeout: OUTCOME_TIMEOUT }).not.toBe('pending')
    expect(await attacker.title()).toBe('refused')
  })
})
