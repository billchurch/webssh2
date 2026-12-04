/**
 * E2E: the opt-in connection info in the status bar (#679).
 *
 * Each scenario needs its own options.connectionInfo and algorithm preset,
 * so each starts a private gateway on a dedicated port, against the SSH
 * test container.
 */
import { test, expect, type Page } from '@playwright/test'
import { TEST_CONFIG } from './constants.js'
import { connectWithBasicAuth, waitForV2Prompt } from './v2-helpers.js'
import { TEST_PORTS } from '../test-constants.js'
import { startGateway, stopGateway, type Gateway } from './utils/gateway.js'

const E2E_ENABLED = process.env.ENABLE_E2E_SSH === '1'

const ENABLED_PORT = TEST_PORTS.e2eConnectionInfoEnabled
const CNSA1_PORT = TEST_PORTS.e2eConnectionInfoCnsa1
const DISABLED_PORT = TEST_PORTS.e2eConnectionInfoDisabled

// Isolated: no config.json, so the shipped default algorithms apply unless
// a scenario sets a preset
const GATEWAY_OPTIONS = {
  unset: ['WEBSSH2_OPTIONS_CONNECTION_INFO', 'WEBSSH2_SSH_ALGORITHMS_PRESET'],
  isolated: true,
}

async function connect(page: Page, gateway: Gateway): Promise<void> {
  await connectWithBasicAuth(
    page,
    gateway.baseUrl,
    TEST_CONFIG.validUsername,
    TEST_CONFIG.validPassword,
    TEST_CONFIG.sshHost,
    TEST_CONFIG.sshPort
  )
  await waitForV2Prompt(page)
}

test.describe('connection info in the status bar (#679)', () => {
  // Reason: requires a live Docker SSH test server; opt-in only via ENABLE_E2E_SSH=1.
  test.skip(!E2E_ENABLED, 'Set ENABLE_E2E_SSH=1 to run this test')

  // The strongest-first default negotiates a CNSA kex and cipher with the
  // test server, but its ed25519 host key is outside cnsa1: classical
  test('shows the negotiated algorithms, tagged classical, when enabled', async ({ page }, testInfo) => {
    const gateway = await startGateway(
      ENABLED_PORT,
      { WEBSSH2_OPTIONS_CONNECTION_INFO: 'true' },
      GATEWAY_OPTIONS
    )
    try {
      await connect(page, gateway)

      const tag = page.getByRole('button', { name: /^Connection security:/ })
      await expect(tag).toHaveText('classical')
      await tag.click()

      const details = page.getByRole('dialog', { name: 'Connection details' })
      await expect(details).toBeVisible()
      await expect(details).toContainText('Key exchange')
      await expect(details).toContainText('ecdh-sha2-nistp384')
      await expect(details).toContainText('Host key')
      await expect(details).toContainText('ssh-ed25519')
      await expect(details).toContainText('Cipher')
      await expect(details).toContainText('aes256-gcm@openssh.com')
      const shot = testInfo.outputPath('connection-info-classical.png')
      await page.screenshot({ path: shot })
      await testInfo.attach('connection-info-classical', { path: shot, contentType: 'image/png' })

      await page.keyboard.press('Escape')
      await expect(details).toBeHidden()
    } finally {
      stopGateway(gateway)
    }
  })

  test('tags a cnsa1-preset session CNSA 1.0', async ({ page }, testInfo) => {
    const gateway = await startGateway(
      CNSA1_PORT,
      { WEBSSH2_OPTIONS_CONNECTION_INFO: 'true', WEBSSH2_SSH_ALGORITHMS_PRESET: 'cnsa1' },
      GATEWAY_OPTIONS
    )
    try {
      await connect(page, gateway)

      const tag = page.getByRole('button', { name: /^Connection security:/ })
      await expect(tag).toHaveText('CNSA 1.0')
      await tag.click()
      const details = page.getByRole('dialog', { name: 'Connection details' })
      await expect(details).toContainText('ecdh-sha2-nistp384')
      const shot = testInfo.outputPath('connection-info-cnsa1.png')
      await page.screenshot({ path: shot })
      await testInfo.attach('connection-info-cnsa1', { path: shot, contentType: 'image/png' })
    } finally {
      stopGateway(gateway)
    }
  })

  test('shows nothing when the option is off', async ({ page }) => {
    const gateway = await startGateway(DISABLED_PORT, {}, GATEWAY_OPTIONS)
    try {
      await connect(page, gateway)
      await expect(page.getByTestId('connection-info')).toHaveCount(0)
    } finally {
      stopGateway(gateway)
    }
  })
})
