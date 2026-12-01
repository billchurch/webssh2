import { findPackageJSON } from 'node:module'
import { dirname, join } from 'node:path'

export function getClientPublicPath(): string {
  // Locate the dependency as data without importing or evaluating its package
  // entrypoint. This works for local, global, and hoisted installations.
  const packageJsonPath = findPackageJSON('webssh2_client', import.meta.url)
  if (packageJsonPath === undefined) {
    throw new Error('webssh2_client package not found')
  }
  return join(dirname(packageJsonPath), 'client', 'public')
}
