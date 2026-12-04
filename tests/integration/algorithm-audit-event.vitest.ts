// tests/integration/algorithm-audit-event.vitest.ts
// ssh.algorithmAudit against a real OpenSSH server (issue #677): the SSH
// service logs ssh_algorithms_negotiated on the handshake, and at warn under
// the cnsa1 profile when the default lists negotiate curve25519. Needs the
// test SSH container:
//   docker run --rm -d -p 2289:22 -e SSH_USER=testuser -e SSH_PASSWORD=testpassword \
//     ghcr.io/billchurch/ssh_test:alpine
// then ENABLE_E2E_SSH=1 npx vitest run tests/integration/algorithm-audit-event.vitest.ts

import { describe, expect, it } from 'vitest'
import { loadEnhancedConfig } from '../../app/config.js'
import type { ConfigFileResolution } from '../../app/config/config-loader.js'
import {
  ALGORITHM_AUDIT_ENABLED_ENV,
  ALGORITHM_AUDIT_PROFILE_ENV
} from '../../app/config/algorithm-audit.js'
import { SSHServiceImpl } from '../../app/services/ssh/ssh-service.js'
import { createSessionId } from '../../app/types/branded.js'
import {
  createMockStore,
  createStructuredLoggerStub,
  type StructuredLoggerStub
} from '../test-utils.js'
import {
  TEST_IPS,
  TEST_PASSWORD_ALT,
  TEST_PORTS,
  TEST_SESSION_SECRET,
  TEST_TIMEOUTS,
  TEST_USERNAME
} from '../test-constants.js'

const noFile: ConfigFileResolution = { location: 'currentWorkingDirectory', exists: false }

type LoggedEntry = StructuredLoggerStub['entries'][number]

async function connectAndCollect(env: Record<string, string>): Promise<LoggedEntry[]> {
  const loaded = await loadEnhancedConfig(noFile, TEST_SESSION_SECRET, env)
  if (!loaded.ok) {
    throw new Error(JSON.stringify(loaded.error))
  }

  const structured = createStructuredLoggerStub()
  const noop = (): void => undefined
  const service = new SSHServiceImpl(
    {
      config: loaded.value,
      logger: { debug: noop, info: noop, warn: noop, error: noop },
      createStructuredLogger: () => structured
    },
    createMockStore()
  )

  const result = await service.connect({
    sessionId: createSessionId('algorithm-audit-it'),
    host: TEST_IPS.LOCALHOST,
    port: TEST_PORTS.sshServer,
    username: TEST_USERNAME,
    password: TEST_PASSWORD_ALT,
    readyTimeout: TEST_TIMEOUTS.long
  })
  if (!result.ok) {
    throw result.error
  }
  await service.disconnect(result.value.id)

  return structured.entries.filter((logged) => logged.entry.event === 'ssh_algorithms_negotiated')
}

describe.runIf(process.env['ENABLE_E2E_SSH'] === '1')(
  'ssh_algorithms_negotiated against the test SSH server',
  () => {
    it('is not logged by default', async () => {
      expect(await connectAndCollect({})).toEqual([])
    })

    it('logs the negotiated set at info when enabled without a profile', async () => {
      const events = await connectAndCollect({ [ALGORITHM_AUDIT_ENABLED_ENV]: 'true' })
      console.info('negotiated event', JSON.stringify(events))

      expect(events).toHaveLength(1)
      const [event] = events
      expect(event?.level).toBe('info')
      expect(event?.entry.context).toMatchObject({
        targetHost: TEST_IPS.LOCALHOST,
        targetPort: TEST_PORTS.sshServer,
        status: 'success'
      })
      expect(event?.entry.context?.connectionId).toBeDefined()
      expect(event?.entry.data).toMatchObject({ kex: 'curve25519-sha256' })
      expect(JSON.stringify(event)).not.toContain(TEST_PASSWORD_ALT)
    })

    it('logs at warn under the cnsa1 profile when curve25519 is negotiated', async () => {
      const events = await connectAndCollect({
        [ALGORITHM_AUDIT_ENABLED_ENV]: 'true',
        [ALGORITHM_AUDIT_PROFILE_ENV]: 'cnsa1'
      })
      console.info('cnsa1 profile event', JSON.stringify(events))

      expect(events).toHaveLength(1)
      const [event] = events
      expect(event?.level).toBe('warn')
      expect(event?.entry.context?.reason).toBe('algorithms_out_of_profile')
      expect(event?.entry.data).toMatchObject({
        kex: 'curve25519-sha256',
        profile: 'cnsa1'
      })
      expect(event?.entry.data?.['outOfProfile']).toContain('kex')
    })
  },
  TEST_TIMEOUTS.network
)
