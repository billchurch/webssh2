/**
 * scripts/audit-gate.mjs fails closed: when npm audit itself fails (here,
 * an unreachable registry), npm prints an error object with no
 * vulnerabilities in it, and the gate must not read that as "nothing found".
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const gate = fileURLToPath(
  new URL('../scripts/audit-gate.mjs', import.meta.url)
)

describe('audit gate', () => {
  it('fails when npm audit cannot reach the registry', () => {
    const run = spawnSync(process.execPath, [gate], {
      encoding: 'utf8',
      env: {
        ...process.env,
        // Port 9 (discard) on loopback: connection refused, no network used
        npm_config_registry: 'http://127.0.0.1:9/',
        npm_config_fetch_retries: '0'
      },
      timeout: 60_000
    })
    assert.notEqual(run.status, 0, run.stdout)
    assert.doesNotMatch(run.stdout, /audit gate passed/)
    assert.match(run.stderr, /npm audit failed/)
  })
})
