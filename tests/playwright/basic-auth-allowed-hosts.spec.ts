/**
 * Basic Auth deep links auto-connect only to targets in
 * ssh.basicAuthAllowedHosts (set in playwright.config.ts). Any other target
 * opens the login form with the host and port filled in, and the browser's
 * Basic Auth credentials are not used.
 */
import { test, expect } from '@playwright/test'
import { TEST_CONFIG, TIMEOUTS } from './constants.js'

const E2E_ENABLED = process.env.ENABLE_E2E_SSH === '1'

test.describe('Basic Auth allowed hosts', () => {
  // Reason: requires the e2e server started by playwright.config.ts; opt-in only via ENABLE_E2E_SSH=1.
  test.skip(!E2E_ENABLED, 'Set ENABLE_E2E_SSH=1 to run this test')

  test('a target not in the list gets the prefilled login form and no connect attempt', async ({ page }) => {
    // Not in the allowlist; a connect attempt would fail with ENOTFOUND
    const blockedHost = `blocked.${TEST_CONFIG.nonExistentHost}`
    const authPrefix = `://${TEST_CONFIG.validUsername}:${TEST_CONFIG.validPassword}@`
    const baseUrlWithAuth = TEST_CONFIG.baseUrl.replace('://', authPrefix)
    const socketUrls: string[] = []
    page.on('websocket', (ws) => {
      socketUrls.push(ws.url())
    })
    await page.goto(`${baseUrlWithAuth}/ssh/host/${blockedHost}?port=${TEST_CONFIG.sshPort}`)

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'WebSSH2 Login' })).toBeVisible({
      timeout: TIMEOUTS.CONNECTION
    })
    await expect(dialog).toContainText(`Connecting to ${blockedHost}:${TEST_CONFIG.sshPort}`)
    // The page opened the login form without connecting: no socket at all
    expect(socketUrls).toEqual([])
    await expect(dialog.getByRole('textbox', { name: 'Username' })).toHaveValue('')
    await expect(dialog.getByRole('textbox', { name: 'Password' })).toHaveValue('')
    await expect(page.locator('text=/Connection Failed|ENOTFOUND|getaddrinfo/i')).toHaveCount(0)
  })
})
