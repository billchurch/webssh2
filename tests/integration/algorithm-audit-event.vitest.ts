// tests/integration/algorithm-audit-event.vitest.ts
// ssh.algorithmAudit against a real OpenSSH server (issue #677): the SSH
// service logs ssh_algorithms_negotiated on the handshake, and at warn under
// the cnsa1 profile when curve25519 is negotiated. The default kex order is
// strongest first (#685), so the default case expects the first configured
// kex, and the cnsa1 case pins kex to curve25519. Needs the test SSH container:
//   docker run --rm -d -p 2289:22 -e SSH_USER=testuser -e SSH_PASSWORD=testpassword \
//     ghcr.io/billchurch/ssh_test:alpine
// then ENABLE_E2E_SSH=1 npx vitest run tests/integration/algorithm-audit-event.vitest.ts

import { describe, expect, it } from 'vitest'
import { loadEnhancedConfig } from '../../app/config.js'
import type { ConfigFileResolution } from '../../app/config/config-loader.js'
import { ALGORITHM_ENV_VARS } from '../../app/constants/algorithm-env-vars.js'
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

interface Collected {
  readonly events: LoggedEntry[]
  readonly configuredKex: readonly string[]
}

const noop = (): void => undefined

const CURVE25519_KEX = 'curve25519-sha256'

async function connectAndCollect(env: Record<string, string>): Promise<Collected> {
  const loaded = await loadEnhancedConfig(noFile, TEST_SESSION_SECRET, env)
  if (!loaded.ok) {
    throw new Error(JSON.stringify(loaded.error))
  }

  const structured = createStructuredLoggerStub()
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

  return {
    events: structured.entries.filter(
      (logged) => logged.entry.event === 'ssh_algorithms_negotiated'
    ),
    configuredKex: loaded.value.ssh.algorithms.kex
  }
}

describe.runIf(process.env['ENABLE_E2E_SSH'] === '1')(
  'ssh_algorithms_negotiated against the test SSH server',
  () => {
    it('is not logged by default', async () => {
      const { events } = await connectAndCollect({})
      expect(events).toEqual([])
    })

    it('logs the negotiated set at info when enabled without a profile', async () => {
      const { events, configuredKex } = await connectAndCollect({
        [ALGORITHM_AUDIT_ENABLED_ENV]: 'true'
      })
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
      // OpenSSH supports the whole default kex list, and the client's order
      // decides the kex, so the first configured entry is negotiated.
      expect(configuredKex[0]).toBeDefined()
      expect(event?.entry.data).toMatchObject({ kex: configuredKex[0] })
      expect(JSON.stringify(event)).not.toContain(TEST_PASSWORD_ALT)
    })

    it('logs at warn under the cnsa1 profile when curve25519 is negotiated', async () => {
      const { events } = await connectAndCollect({
        [ALGORITHM_AUDIT_ENABLED_ENV]: 'true',
        [ALGORITHM_AUDIT_PROFILE_ENV]: 'cnsa1',
        [ALGORITHM_ENV_VARS.KEX]: CURVE25519_KEX
      })
      console.info('cnsa1 profile event', JSON.stringify(events))

      expect(events).toHaveLength(1)
      const [event] = events
      expect(event?.level).toBe('warn')
      expect(event?.entry.context?.reason).toBe('algorithms_out_of_profile')
      expect(event?.entry.data).toMatchObject({
        kex: CURVE25519_KEX,
        profile: 'cnsa1'
      })
      expect(event?.entry.data?.['outOfProfile']).toContain('kex')
    })
  },
  TEST_TIMEOUTS.network
)
