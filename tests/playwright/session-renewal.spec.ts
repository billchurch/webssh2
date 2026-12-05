/* global document */
/**
 * Logins in a real browser after the session hardening: a credential POST
 * and a Basic Auth login get a new session id and still connect, several
 * tabs of one Basic Auth session keep working, a link with a password in
 * its query string is refused, and the login form still works.
 */
import { test, expect, type BrowserContext } from '@playwright/test'
import { TEST_CONFIG } from './constants.js'
import {
  buildBasicAuthUrl,
  connectAndWaitForTerminal,
  executeAndVerifyCommand,
  validCredentials,
  waitForV2Connection,
  waitForV2Prompt,
  waitForV2Terminal
} from './v2-helpers.js'

const E2E_ENABLED = process.env.ENABLE_E2E_SSH === '1'
const SESSION_COOKIE = 'webssh2.sid'

const sessionCookieValue = async (context: BrowserContext): Promise<string | undefined> =>
  (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE)?.value

test.describe('session renewal at login', () => {
  // Reason: requires the e2e server and SSH container; opt-in only via ENABLE_E2E_SSH=1.
  test.skip(!E2E_ENABLED, 'Set ENABLE_E2E_SSH=1 to run this test')

  test('a form POST login gets a new session id and connects', async ({ page, context }) => {
    // A stored session without credentials, as another page could plant it:
    // the store keeps none for page options alone, so log in and clear it
    await page.request.post(`${TEST_CONFIG.baseUrl}/ssh/`, {
      form: {
        host: TEST_CONFIG.sshHost,
        port: String(TEST_CONFIG.sshPort),
        username: TEST_CONFIG.validUsername,
        password: TEST_CONFIG.invalidPassword
      }
    })
    await page.request.get(`${TEST_CONFIG.baseUrl}/ssh/clear-credentials`)
    const before = await sessionCookieValue(context)
    expect(before).toBeDefined()
    await page.goto(`${TEST_CONFIG.baseUrl}/ssh/`)

    // A same-origin form POST, as a portal page on the gateway would send
    await page.evaluate(
      ({ host, port, username, password }) => {
        const form = document.createElement('form')
        form.method = 'POST'
        form.action = '/ssh/'
        for (const [name, value] of Object.entries({ host, port, username, password })) {
          const input = document.createElement('input')
          input.type = 'hidden'
          input.name = name
          input.value = value
          form.append(input)
        }
        document.body.append(form)
        form.submit()
      },
      {
        host: TEST_CONFIG.sshHost,
        port: String(TEST_CONFIG.sshPort),
        username: TEST_CONFIG.validUsername,
        password: TEST_CONFIG.validPassword
      }
    )
    await waitForV2Connection(page)
    await waitForV2Terminal(page)
    await waitForV2Prompt(page)

    const after = await sessionCookieValue(context)
    expect(after).toBeDefined()
    expect(after).not.toBe(before)
  })

  test('two tabs of one Basic Auth session both connect', async ({ context }) => {
    const url = buildBasicAuthUrl(
      TEST_CONFIG.baseUrl,
      TEST_CONFIG.validUsername,
      TEST_CONFIG.validPassword,
      TEST_CONFIG.sshHost,
      TEST_CONFIG.sshPort
    )
    const first = await context.newPage()
    await first.goto(url)
    await waitForV2Terminal(first)
    await waitForV2Prompt(first)
    const firstId = await sessionCookieValue(context)

    const second = await context.newPage()
    await second.goto(url)
    await waitForV2Terminal(second)
    await waitForV2Prompt(second)
    // Same Basic Auth credentials: the session keeps its id
    expect(await sessionCookieValue(context)).toBe(firstId)

    await executeAndVerifyCommand(first, 'echo tab-one-ok', 'tab-one-ok')
    await executeAndVerifyCommand(second, 'echo tab-two-ok', 'tab-two-ok')
  })

  test('a link with a password in the query string is refused; the form still logs in', async ({ page }) => {
    const query = new URLSearchParams({
      host: TEST_CONFIG.sshHost,
      port: String(TEST_CONFIG.sshPort),
      username: TEST_CONFIG.validUsername,
      password: TEST_CONFIG.validPassword
    })
    const response = await page.goto(`${TEST_CONFIG.baseUrl}/ssh/?${query.toString()}`)
    expect(response?.status()).toBe(400)
    await expect(page.locator('body')).toContainText('Credentials are not accepted in the URL')

    await page.goto(`${TEST_CONFIG.baseUrl}/ssh/`)
    await connectAndWaitForTerminal(page, validCredentials())
  })
})
