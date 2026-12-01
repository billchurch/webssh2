#!/usr/bin/env node
/**
 * npm audit gate (supply-chain policy: fail on HIGH / CRITICAL).
 *
 * 1. Production tree (`--omit=dev`): any HIGH or CRITICAL advisory fails.
 *    No exceptions.
 * 2. Full tree: any HIGH or CRITICAL advisory fails unless its GHSA id is
 *    listed in `.audit-allowlist.json` with a `reviewBy` date that has not
 *    passed. Expired entries fail, forcing a re-review. A missing, malformed
 *    or more-than-90-days-out `reviewBy` also fails (fail closed).
 *
 * Allowlisted advisories must be dev-only, have no upstream fix, and be
 * assessed in SECURITY.md. Stale entries (no longer reported) are flagged
 * so they can be removed.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const BLOCKING = new Set(['high', 'critical'])
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const allowlistPath = path.join(root, '.audit-allowlist.json')

/**
 * npm's CLI script, found next to the running node (a node install ships npm
 * in ../lib/node_modules/npm, or node_modules/npm on Windows). Run with
 * process.execPath, so neither node nor npm is looked up through PATH.
 */
function npmCli() {
  const bin = path.dirname(process.execPath)
  const candidates = [
    path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ]
  const found = candidates.find((candidate) => existsSync(candidate))
  if (found === undefined) {
    throw new Error(`npm-cli.js not found next to ${process.execPath}`)
  }
  return found
}

function runAudit(extraArgs) {
  const result = spawnSync(
    process.execPath,
    [npmCli(), 'audit', '--json', ...extraArgs],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  )
  if (result.error !== undefined) {
    throw new Error(`npm audit could not run: ${result.error.message}`)
  }
  // npm audit exits 0 (nothing found) or 1 (vulnerabilities found)
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`npm audit exited ${String(result.status)}`)
  }
  if (result.stdout === null || result.stdout === '') {
    throw new Error(`npm audit produced no output: ${result.stderr ?? ''}`)
  }
  return checkReport(JSON.parse(result.stdout))
}

/**
 * Fail closed: an npm error (registry unreachable, bad proxy, ...) is also
 * printed as JSON, with no vulnerabilities in it. Only a real v2 audit
 * report counts.
 */
function checkReport(report) {
  if (report === null || typeof report !== 'object') {
    throw new Error('npm audit did not return a JSON object')
  }
  if (report.error !== undefined) {
    throw new Error(`npm audit failed: ${JSON.stringify(report.error)}`)
  }
  if (
    report.auditReportVersion !== 2 ||
    typeof report.vulnerabilities !== 'object' ||
    report.vulnerabilities === null ||
    typeof report.metadata?.vulnerabilities !== 'object'
  ) {
    throw new Error('npm audit returned something other than an audit report')
  }
  return report
}

/** Blocking advisories as Map<ghsaId, { pkg, severity, title }>. */
function blockingAdvisories(report) {
  const found = new Map()
  for (const vuln of Object.values(report.vulnerabilities)) {
    for (const via of vuln.via) {
      if (typeof via !== 'object' || !BLOCKING.has(via.severity)) {
        continue
      }
      const id = typeof via.url === 'string' ? via.url.split('/').pop() : ''
      if (
        id === undefined ||
        !/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(id)
      ) {
        // Never let an unidentifiable advisory match an allowlist entry
        throw new Error(
          `${via.severity} advisory for ${via.name} has no GHSA id: ${String(via.url)}`
        )
      }
      found.set(id, { pkg: via.name, severity: via.severity, title: via.title })
    }
  }
  return found
}

function loadAllowlist() {
  const raw = JSON.parse(readFileSync(allowlistPath, 'utf8'))
  return new Map(raw.advisories.map((entry) => [entry.id, entry]))
}

const failures = []
const today = new Date().toISOString().slice(0, 10)
const MAX_REVIEW_DAYS = 90
const latestReviewBy = new Date(Date.now() + MAX_REVIEW_DAYS * 86_400_000)
  .toISOString()
  .slice(0, 10)

/**
 * Fail closed: a missing, malformed, impossible (e.g. 2026-02-30) or
 * too-distant reviewBy must never count as an acceptance.
 */
function isValidReviewBy(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) {
    return false
  }
  return parsed.toISOString().slice(0, 10) === value && value <= latestReviewBy
}

const prod = blockingAdvisories(runAudit(['--omit=dev']))
for (const [id, adv] of prod) {
  failures.push(`production: ${adv.severity} ${adv.pkg} ${id} — ${adv.title}`)
}

const allowlist = loadAllowlist()
const all = blockingAdvisories(runAudit([]))
for (const [id, adv] of all) {
  if (prod.has(id)) {
    continue
  }
  const entry = allowlist.get(id)
  if (entry === undefined) {
    failures.push(
      `dev: ${adv.severity} ${adv.pkg} ${id} — ${adv.title} (not allowlisted)`
    )
  } else if (!isValidReviewBy(entry.reviewBy)) {
    failures.push(
      `dev: ${id} allowlist entry has an invalid reviewBy (${String(entry.reviewBy)}); ` +
        `use a real YYYY-MM-DD date at most ${MAX_REVIEW_DAYS} days out`
    )
  } else if (entry.reviewBy < today) {
    failures.push(
      `dev: ${id} allowlist entry expired on ${entry.reviewBy}; re-review it`
    )
  } else {
    console.log(
      `accepted: ${adv.severity} ${adv.pkg} ${id} (review by ${entry.reviewBy})`
    )
  }
}

for (const id of allowlist.keys()) {
  if (!all.has(id)) {
    console.warn(
      `stale: ${id} is allowlisted but no longer reported; remove it`
    )
  }
}

if (failures.length > 0) {
  console.error(`\naudit gate FAILED (${failures.length}):`)
  for (const failure of failures) {
    console.error(`  - ${failure}`)
  }
  process.exit(1)
}
console.log('audit gate passed')
