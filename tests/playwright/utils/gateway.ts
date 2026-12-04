/**
 * A short-lived gateway (`node dist/index.js`) for a spec that needs
 * different env than the shared Playwright webServer, on its own port.
 * Follows the spawn/teardown shape of scripts/start-server.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { expect } from '@playwright/test'
import { TEST_CONFIG } from '../constants.js'
import { TEST_SESSION_SECRET_VALID } from '../../test-constants.js'

const GATEWAY_STARTUP_TIMEOUT = 15_000

export interface Gateway {
  readonly proc: ChildProcess
  readonly baseUrl: string
}

/**
 * Start a gateway on `port` with `env` applied. The variables named in
 * `unset` are removed from the inherited environment first, so a scenario
 * that leaves one out is hermetic whatever the shell exports.
 */
export async function startGateway(
  port: number,
  env: Record<string, string>,
  unset: readonly string[] = []
): Promise<Gateway> {
  const baseEnv = { ...process.env }
  for (const name of unset) {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- names come from the spec
    delete baseEnv[name]
  }

  const proc = spawn(process.execPath, ['dist/index.js'], {
    stdio: 'pipe',
    env: {
      ...baseEnv,
      WEBSSH2_LISTEN_PORT: String(port),
      WEBSSH2_SESSION_SECRET: TEST_SESSION_SECRET_VALID,
      // The Basic Auth deep link must be allowed to auto-connect
      WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS: `${TEST_CONFIG.sshHost}:${TEST_CONFIG.sshPort}`,
      ...env,
    },
  })

  let stderrOutput = ''
  proc.stderr.on('data', (chunk: Buffer) => {
    stderrOutput += chunk.toString()
  })

  const baseUrl = `http://localhost:${port}`
  try {
    await expect
      .poll(
        async () => {
          try {
            const res = await fetch(`${baseUrl}/ssh`)
            return res.status
          } catch {
            return 0
          }
        },
        { timeout: GATEWAY_STARTUP_TIMEOUT }
      )
      .toBeGreaterThan(0)
  } catch (error) {
    proc.kill()
    throw new Error(`Gateway on port ${port} failed to start: ${stderrOutput}`, { cause: error })
  }
  return { proc, baseUrl }
}

export function stopGateway(gateway: Gateway): void {
  gateway.proc.kill()
}
