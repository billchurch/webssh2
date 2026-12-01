import { findPackageJSON } from 'node:module'
import { dirname, join } from 'node:path'

/**
 * The browser client is built from `client/` into the server package's own
 * `dist/public` (`npm run build`). Resolve it from the package that contains
 * `moduleUrl`, so the same answer holds for the compiled server
 * (`dist/app/client-path.js`), the TypeScript source under tsx or Vitest, an
 * extracted release tarball and an npm install.
 */
export function resolveClientPublicPath(moduleUrl: string): string {
  const packageJsonPath = findPackageJSON('..', moduleUrl)
  if (packageJsonPath === undefined) {
    throw new Error(`no package.json above ${moduleUrl}`)
  }
  return join(dirname(packageJsonPath), 'dist', 'public')
}

export function getClientPublicPath(): string {
  return resolveClientPublicPath(import.meta.url)
}
