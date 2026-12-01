/**
 * Build metadata for the bundle banner: the commit sha and commit date.
 *
 * Read in order from the environment (`GIT_SHA`, `GIT_COMMIT_DATE`), from
 * `git`, and then from fixed defaults, so the build works where there is no
 * `.git` (the Docker build context excludes it). The defaults are constants,
 * never the build time, so a build stays reproducible: the same inputs give
 * the same bundle.
 *
 * Values from the environment end up inside JS/CSS comments and an HTML
 * comment, so anything that is not a plain sha or ISO 8601 date is rejected
 * rather than passed through.
 */

import { execFileSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import path from 'node:path'

export const DEFAULT_COMMIT_HASH = 'unknown'
export const DEFAULT_COMMIT_DATE = '1970-01-01T00:00:00Z'

const SHA = /^[0-9a-f]{7,40}$/i
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

/**
 * Where git is looked for. Fixed system directories only, never PATH, so a
 * writable directory early in PATH can't substitute its own `git`.
 */
export const GIT_DIRS = ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']

/** The first executable `git` in `dirs`, or null. */
export function findGit(dirs = GIT_DIRS) {
  for (const dir of dirs) {
    const candidate = path.join(dir, 'git')
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // not here; try the next directory
    }
  }
  return null
}

/**
 * Runs git in `cwd`; returns its trimmed stdout, or '' if git is missing or
 * fails (the caller then falls back to fixed defaults).
 */
export function runGit(args, cwd, gitPath = findGit()) {
  if (gitPath === null) {
    return ''
  }
  try {
    return execFileSync(gitPath, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return ''
  }
}

function pick(name, fromEnv, fromGit, pattern, fallback) {
  const envValue = (fromEnv ?? '').trim()
  if (envValue !== '') {
    if (!pattern.test(envValue)) {
      throw new Error(
        `${name} is not a valid value: ${JSON.stringify(envValue)}`
      )
    }
    return envValue
  }
  const gitValue = fromGit()
  return pattern.test(gitValue) ? gitValue : fallback
}

/**
 * @param {{ env?: Record<string, string | undefined>,
 *           git?: (args: string[]) => string }} [options]
 * @returns {{ commitHash: string, commitDate: string }}
 */
export function resolveBuildInfo({ env = process.env, git = runGit } = {}) {
  return {
    commitHash: pick(
      'GIT_SHA',
      env.GIT_SHA,
      () => git(['rev-parse', '--short', 'HEAD']),
      SHA,
      DEFAULT_COMMIT_HASH
    ),
    // Commit date, not build time: keeps the build reproducible.
    commitDate: pick(
      'GIT_COMMIT_DATE',
      env.GIT_COMMIT_DATE,
      () => git(['log', '-1', '--format=%cI']),
      ISO_DATE,
      DEFAULT_COMMIT_DATE
    )
  }
}
