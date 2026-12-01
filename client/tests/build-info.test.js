/**
 * Build metadata for the bundle banner (client/src/build-info.mjs): the
 * environment wins, then git, then fixed defaults, so the client builds
 * without .git (Docker) and stays reproducible.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULT_COMMIT_DATE,
  DEFAULT_COMMIT_HASH,
  findGit,
  resolveBuildInfo,
  runGit
} from '../client/src/build-info.mjs'

const SHA = 'f17d468'
const DATE = '2026-10-21T06:48:36-04:00'

/** A git stub that answers like `git` would, and records its calls. */
function gitStub(answers) {
  const calls = []
  const git = (args) => {
    calls.push(args.join(' '))
    return answers[args[0]] ?? ''
  }
  return { git, calls }
}

describe('resolveBuildInfo', () => {
  it('uses GIT_SHA and GIT_COMMIT_DATE and never calls git', () => {
    const { git, calls } = gitStub({ 'rev-parse': 'deadbee', log: DATE })
    const info = resolveBuildInfo({
      env: { GIT_SHA: SHA, GIT_COMMIT_DATE: '2026-01-02T03:04:05Z' },
      git
    })
    assert.deepStrictEqual(info, {
      commitHash: SHA,
      commitDate: '2026-01-02T03:04:05Z'
    })
    assert.deepStrictEqual(calls, [])
  })

  it('falls back to git when the environment is unset or blank', () => {
    const { git, calls } = gitStub({ 'rev-parse': SHA, log: DATE })
    const info = resolveBuildInfo({ env: { GIT_SHA: '  ' }, git })
    assert.deepStrictEqual(info, { commitHash: SHA, commitDate: DATE })
    assert.deepStrictEqual(calls, [
      'rev-parse --short HEAD',
      'log -1 --format=%cI'
    ])
  })

  it('falls back to fixed defaults when git has nothing', () => {
    const { git } = gitStub({})
    const info = resolveBuildInfo({ env: {}, git })
    assert.deepStrictEqual(info, {
      commitHash: DEFAULT_COMMIT_HASH,
      commitDate: DEFAULT_COMMIT_DATE
    })
  })

  it('ignores git output that is not a sha or a date', () => {
    const { git } = gitStub({
      'rev-parse': 'fatal: not a git repository',
      log: 'yesterday'
    })
    const info = resolveBuildInfo({ env: {}, git })
    assert.deepStrictEqual(info, {
      commitHash: DEFAULT_COMMIT_HASH,
      commitDate: DEFAULT_COMMIT_DATE
    })
  })

  for (const [name, value] of [
    ['GIT_SHA', 'abc */ alert(1) /*'],
    ['GIT_SHA', 'main'],
    ['GIT_COMMIT_DATE', '2026-10-21 --> <script>'],
    ['GIT_COMMIT_DATE', 'now']
  ]) {
    it(`rejects ${name}=${JSON.stringify(value)}`, () => {
      const { git } = gitStub({ 'rev-parse': SHA, log: DATE })
      assert.throws(
        () => resolveBuildInfo({ env: { [name]: value }, git }),
        new RegExp(name)
      )
    })
  }
})

describe('runGit', () => {
  it('returns an empty string outside a git work tree', (t) => {
    const probe = spawnSync('git', ['--version'], { encoding: 'utf8' })
    if (probe.status !== 0) {
      t.skip('git is not installed')
      return
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-info-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    assert.strictEqual(runGit(['rev-parse', '--short', 'HEAD'], dir), '')
  })

  it('returns an empty string when there is no git', () => {
    assert.strictEqual(runGit(['--version'], os.tmpdir(), null), '')
  })
})

describe('findGit', () => {
  it('returns the first executable git in the given directories', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'find-git-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const empty = path.join(root, 'empty')
    const notExec = path.join(root, 'not-exec')
    const good = path.join(root, 'good')
    for (const dir of [empty, notExec, good]) fs.mkdirSync(dir)
    fs.writeFileSync(path.join(notExec, 'git'), '', { mode: 0o644 })
    fs.writeFileSync(path.join(good, 'git'), '', { mode: 0o755 })
    assert.strictEqual(findGit([empty, notExec, good]), path.join(good, 'git'))
  })

  it('returns null when no directory has git', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'find-git-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    assert.strictEqual(findGit([root]), null)
  })

  it('never looks in PATH', () => {
    assert.strictEqual(findGit([]), null)
  })
})
