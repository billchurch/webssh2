// tests/unit/client-path.vitest.ts
// The server serves the client built from client/ into its own dist/public.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { getClientPublicPath, resolveClientPublicPath } from '../../app/client-path.js'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('getClientPublicPath', () => {
  it('resolves dist/public at the package root', () => {
    expect(getClientPublicPath()).toBe(join(repoRoot, 'dist', 'public'))
  })

  it('finds the built client (npm test builds first)', () => {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- app-resolved public dir
    expect(existsSync(join(getClientPublicPath(), 'client.htm'))).toBe(true)
  })
})

describe('resolveClientPublicPath', () => {
  let tempRoot: string | undefined

  afterEach(() => {
    if (tempRoot !== undefined) {
      rmSync(tempRoot, { recursive: true, force: true })
      tempRoot = undefined
    }
  })

  it('resolves from the compiled server inside an installed package', () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'webssh2-client-path-'))
    const appDir = join(tempRoot, 'dist', 'app')
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test-owned temp path
    mkdirSync(appDir, { recursive: true })
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- test-owned temp path
    writeFileSync(join(tempRoot, 'package.json'), '{"name":"webssh2-server"}')
    const moduleUrl = pathToFileURL(join(appDir, 'client-path.js')).href

    expect(resolveClientPublicPath(moduleUrl)).toBe(join(tempRoot, 'dist', 'public'))
  })
})
