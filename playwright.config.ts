/** Unified Playwright config
 * - Runs tests in tests/playwright
 * - Starts WebSSH2 via webServer
 * - If ENABLE_E2E_SSH=1, starts containerized sshd in global setup and stops in teardown
 */
import { defineConfig, devices } from '@playwright/test'
import {
  WEB_PORT,
  BASE_URL,
  TIMEOUTS,
  SSH_PORT,
  SSH_HOST,
  USERNAME,
  PASSWORD,
  NON_EXISTENT_HOST
} from './tests/playwright/constants.js'

const enableE2E = process.env.ENABLE_E2E_SSH === '1'

export default defineConfig({
  testDir: './tests/playwright',
  testIgnore: '**/debug/**',
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: TIMEOUTS.ACTION,
    navigationTimeout: TIMEOUTS.NAVIGATION,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    // Keep server logs quiet by default; opt-in with E2E_DEBUG
    command: 'tsx ./tests/playwright/scripts/start-server.ts',
    url: `${BASE_URL}/ssh`,
    reuseExistingServer: true,
    timeout: TIMEOUTS.WEB_SERVER,
    env: {
      DEBUG: process.env.E2E_DEBUG ?? '',
      WEBSSH2_LISTEN_PORT: String(WEB_PORT),
      E2E_SSH_HOST: SSH_HOST,
      E2E_SSH_PORT: String(SSH_PORT),
      E2E_SSH_USER: USERNAME,
      E2E_SSH_PASS: PASSWORD,
      // Basic Auth deep links auto-connect only to listed targets; the
      // non-existent host is listed so its connection-error tests still connect
      WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: `${SSH_HOST}:${SSH_PORT},${NON_EXISTENT_HOST}:${SSH_PORT}`,
      WEBSSH2_SSH_READY_TIMEOUT: '10000', // Faster timeout for test suite
      // Credential replay is off by default; the suite keeps the menu item
      WEBSSH2_OPTIONS_ALLOW_REPLAY: 'true',
      WEBSSH2_THEMING_ENABLED: 'true',
      WEBSSH2_THEMING_ALLOW_CUSTOM: 'true',
      WEBSSH2_CSP_MODE: process.env.E2E_CSP_MODE ?? 'enforce',
    },
  },
  // Always run global teardown to clean up config.json
  // Only run global setup when E2E SSH tests are enabled (to start the container)
  globalTeardown: './tests/playwright/global-teardown.ts',
  ...(enableE2E
    ? {
        globalSetup: './tests/playwright/global-setup.ts',
      }
    : {}),
})
