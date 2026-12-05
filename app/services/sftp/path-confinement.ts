/**
 * allowedPaths confinement for SFTP paths
 *
 * Resolves a requested path to the absolute, normalised path an operation
 * will use and checks it against the allowed directories, resolved the
 * same way. Pure functions; the caller supplies the remote home directory.
 *
 * @module services/sftp/path-confinement
 */

import { ok, err } from '../../utils/result.js'
import type { Result } from '../../types/result.js'
import type { PathValidationError } from './path-validator.js'

/**
 * Whether allowedPaths confines SFTP access (null or empty means it does not)
 */
export function hasAllowedPaths(
  allowedPaths: readonly string[] | null
): allowedPaths is readonly string[] {
  return allowedPaths !== null && allowedPaths.length > 0
}

/**
 * Whether validating this path needs the remote home directory: only when
 * allowedPaths confines access and the path or an allowed path is not absolute.
 */
export function needsHomeDir(
  requestedPath: string,
  allowedPaths: readonly string[] | null
): boolean {
  if (!hasAllowedPaths(allowedPaths)) {
    return false
  }
  return !isAbsolute(requestedPath) || allowedPaths.some(allowed => !isAbsolute(allowed))
}

/**
 * Resolve a remote path to the absolute, normalised path an operation uses.
 *
 * `~` and `~/...` expand to the home directory, and a relative path resolves
 * against it (an SFTP session's working directory is the home directory).
 * `.`, `..` and repeated slashes collapse; a `..` that would climb above `/`
 * is refused. `~user` and backslashes are refused rather than guessed at.
 */
export function resolveRemotePath(
  requestedPath: string,
  homeDir: string | undefined
): Result<string, PathValidationError> {
  if (requestedPath.includes('\\')) {
    return err({
      code: 'INVALID_PATH',
      message: 'Path cannot contain backslashes',
      path: requestedPath
    })
  }

  if (isAbsolute(requestedPath)) {
    return collapseAbsolutePath(requestedPath, requestedPath)
  }

  const isHomePath = requestedPath === '~' || requestedPath.startsWith('~/')
  if (requestedPath.startsWith('~') && !isHomePath) {
    return err({
      code: 'INVALID_PATH',
      message: 'Only the current user\'s home directory (~) is supported',
      path: requestedPath
    })
  }

  const home = resolveHomeDir(homeDir, requestedPath)
  if (!home.ok) {
    return home
  }

  const relative = isHomePath ? requestedPath.slice(1) : requestedPath
  return collapseAbsolutePath(`${home.value}/${relative}`, requestedPath)
}

/**
 * With allowedPaths: resolve the path to the absolute path the operation will
 * use, then require it to equal or sit under one of the allowed paths,
 * resolved the same way.
 */
export function resolveConfinedPath(
  requestedPath: string,
  allowedPaths: readonly string[],
  homeDir: string | undefined
): Result<string, PathValidationError> {
  const resolved = resolveRemotePath(requestedPath, homeDir)
  if (!resolved.ok) {
    return resolved
  }

  const isAllowed = allowedPaths.some(allowedPath => {
    // An empty entry would otherwise resolve to the home directory
    if (allowedPath === '') {
      return false
    }
    const allowedRoot = resolveRemotePath(allowedPath, homeDir)
    return allowedRoot.ok && isWithin(resolved.value, allowedRoot.value)
  })

  if (!isAllowed) {
    return err({
      code: 'PATH_FORBIDDEN',
      message: 'Path not in allowed directories',
      path: requestedPath
    })
  }

  return resolved
}

/**
 * Where a listing of `~` (the panel's start, and its Home button) begins.
 * Without allowedPaths, or when the home directory is allowed, it is `~`.
 * Otherwise it is the first allowed path that resolves, so the panel opens
 * where the user may look instead of failing on a forbidden home directory.
 */
export function resolveStartPath(
  requestedPath: string,
  allowedPaths: readonly string[] | null,
  homeDir: string | undefined
): string {
  if (requestedPath !== '~' || !hasAllowedPaths(allowedPaths)) {
    return requestedPath
  }
  if (resolveConfinedPath(requestedPath, allowedPaths, homeDir).ok) {
    return requestedPath
  }
  const firstAllowed = allowedPaths.find(
    allowedPath => allowedPath !== '' && resolveRemotePath(allowedPath, homeDir).ok
  )
  return firstAllowed ?? requestedPath
}

/**
 * Whether an absolute, normalised path equals root or lies under it
 * (`/a/bc` is not under `/a/b`)
 */
function isWithin(path: string, root: string): boolean {
  if (root === '/') {
    return true
  }
  return path === root || path.startsWith(`${root}/`)
}

function isAbsolute(path: string): boolean {
  return path.startsWith('/')
}

/**
 * Validate and normalise the home directory that `~` and relative paths resolve against
 */
function resolveHomeDir(
  homeDir: string | undefined,
  requestedPath: string
): Result<string, PathValidationError> {
  const isUsable = homeDir !== undefined
    && isAbsolute(homeDir)
    && !homeDir.includes('\\')
    && !homeDir.includes('\0')
  if (!isUsable) {
    return err({
      code: 'INVALID_PATH',
      message: 'Cannot resolve path without the home directory',
      path: requestedPath
    })
  }
  return collapseAbsolutePath(homeDir, requestedPath)
}

/**
 * Collapse `.`, `..` and repeated slashes in an absolute path. A `..` that
 * would climb above `/` is a traversal attempt.
 */
function collapseAbsolutePath(
  absolutePath: string,
  originalPath: string
): Result<string, PathValidationError> {
  const segments: string[] = []
  for (const segment of absolutePath.split('/')) {
    if (segment === '..') {
      if (segments.length === 0) {
        return err({
          code: 'PATH_TRAVERSAL',
          message: 'Path traversal attempt detected',
          path: originalPath
        })
      }
      segments.pop()
    } else if (segment !== '' && segment !== '.') {
      segments.push(segment)
    }
  }
  return ok(`/${segments.join('/')}`)
}
