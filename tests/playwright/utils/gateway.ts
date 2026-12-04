/**
 * A short-lived gateway (`node dist/index.js`) for a spec that needs
 * different env than the shared Playwright webServer, on its own port.
 * Follows the spawn/teardown shape of scripts/start-server.ts.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect } from '@playwright/test'
import { TEST_CONFIG } from '../constants.js'
import { TEST_SESSION_SECRET_VALID } from '../../test-constants.js'

const GATEWAY_STARTUP_TIMEOUT = 15_000

export interface Gateway {
  readonly proc: ChildProcess
  readonly baseUrl: string
  /** The empty working directory of an isolated gateway, removed on stop */
  readonly isolatedDir?: string
}

export interface GatewayOptions {
  /** Inherited environment variables to remove before `env` is applied */
  readonly unset?: readonly string[]
  /**
   * Run in an empty temporary directory, so the gateway reads no
   * config.json (the shared webServer writes one at the repo root with its
   * own algorithm lists) and runs on the shipped defaults plus `env`.
   */
  readonly isolated?: boolean
}

const SERVER_ENTRY = path.resolve(import.meta.dirname, '..', '..', '..', 'dist', 'index.js')

/**
 * Start a gateway on `port` with `env` applied. The variables named in
 * `unset` are removed from the inherited environment first, so a scenario
 * that leaves one out is hermetic whatever the shell exports.
 */
export async function startGateway(
  port: number,
  env: Record<string, string>,
  options: GatewayOptions = {}
): Promise<Gateway> {
  const unset = options.unset ?? []
  const isolatedDir =
    options.isolated === true ? mkdtempSync(path.join(tmpdir(), 'webssh2-e2e-')) : undefined
  const baseEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !unset.includes(name))
  )

  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    stdio: 'pipe',
    ...(isolatedDir === undefined ? {} : { cwd: isolatedDir }),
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

  const baseUrl = `http://${TEST_CONFIG.sshHost}:${port}`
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
    stopGateway({ proc, baseUrl, ...(isolatedDir === undefined ? {} : { isolatedDir }) })
    throw new Error(`Gateway on port ${port} failed to start: ${stderrOutput}`, { cause: error })
  }
  return { proc, baseUrl, ...(isolatedDir === undefined ? {} : { isolatedDir }) }
}

export function stopGateway(gateway: Gateway): void {
  gateway.proc.kill()
  if (gateway.isolatedDir !== undefined) {
    rmSync(gateway.isolatedDir, { recursive: true, force: true })
  }
}
