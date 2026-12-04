// tests/integration/algorithm-preset-negotiation.vitest.ts
// The cnsa1 and strongest-first presets negotiate CNSA algorithms with a
// real OpenSSH server (issue #674). Needs the test SSH container:
//   docker run --rm -d -p 2289:22 -e SSH_USER=testuser -e SSH_PASSWORD=testpassword \
//     ghcr.io/billchurch/ssh_test:alpine
// then ENABLE_E2E_SSH=1 npx vitest run tests/integration/algorithm-preset-negotiation.vitest.ts

import { describe, expect, it } from 'vitest'
import { Client, type NegotiatedAlgorithms } from 'ssh2'
import { loadEnhancedConfig } from '../../app/config.js'
import type { ConfigFileResolution } from '../../app/config/config-loader.js'
import { ALGORITHM_ENV_VARS } from '../../app/constants/algorithm-env-vars.js'
import {
  TEST_IPS,
  TEST_PASSWORD_ALT,
  TEST_PORTS,
  TEST_SESSION_SECRET,
  TEST_TIMEOUTS,
  TEST_USERNAME
} from '../test-constants.js'

const CNSA_KEX = new Set([
  'ecdh-sha2-nistp384',
  'ecdh-sha2-nistp521',
  'diffie-hellman-group16-sha512',
  'diffie-hellman-group18-sha512'
])

const noFile: ConfigFileResolution = { location: 'currentWorkingDirectory', exists: false }

async function negotiateWithPreset(preset: string): Promise<NegotiatedAlgorithms> {
  const loaded = await loadEnhancedConfig(noFile, TEST_SESSION_SECRET, {
    [ALGORITHM_ENV_VARS.PRESET]: preset
  })
  if (!loaded.ok) {
    throw new Error(JSON.stringify(loaded.error))
  }
  const { algorithms } = loaded.value.ssh

  return new Promise((resolve, reject) => {
    const client = new Client()
    // Negotiation completes before authentication, so the handshake alone
    // carries the answer; the session is closed without logging in.
    client.on('handshake', (negotiated) => {
      resolve(negotiated)
      client.end()
    })
    client.on('error', reject)
    client.connect({
      host: TEST_IPS.LOCALHOST,
      port: TEST_PORTS.sshServer,
      username: TEST_USERNAME,
      password: TEST_PASSWORD_ALT,
      readyTimeout: TEST_TIMEOUTS.long,
      algorithms: {
        kex: algorithms.kex,
        cipher: algorithms.cipher,
        hmac: algorithms.hmac,
        serverHostKey: algorithms.serverHostKey,
        compress: algorithms.compress
      } as NonNullable<Parameters<Client['connect']>[0]['algorithms']>
    })
  })
}

describe.runIf(process.env['ENABLE_E2E_SSH'] === '1')(
  'algorithm preset negotiation against the test SSH server',
  () => {
    it('cnsa1 negotiates ecdh-sha2-nistp384 and aes256-gcm@openssh.com', async () => {
      const negotiated = await negotiateWithPreset('cnsa1')
      console.info('cnsa1 negotiated', JSON.stringify(negotiated))

      expect(negotiated.kex).toBe('ecdh-sha2-nistp384')
      expect(negotiated.cs.cipher).toBe('aes256-gcm@openssh.com')
      expect(negotiated.sc.cipher).toBe('aes256-gcm@openssh.com')
      expect(['ecdsa-sha2-nistp384', 'rsa-sha2-512']).toContain(negotiated.serverHostKey)
    })

    it('strongest-first negotiates a CNSA key exchange', async () => {
      const negotiated = await negotiateWithPreset('strongest-first')
      console.info('strongest-first negotiated', JSON.stringify(negotiated))

      expect(CNSA_KEX.has(negotiated.kex)).toBe(true)
      expect(negotiated.cs.cipher).toBe('aes256-gcm@openssh.com')
    })
  },
  TEST_TIMEOUTS.network
)
