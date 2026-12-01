// tests/unit/client-path.vitest.ts
// The server must locate webssh2_client as data only. Importing the package
// would run its unverified entrypoint inside the gateway process.

import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const entrypointEvaluated = vi.hoisted(() => ({ value: false }))

vi.mock('webssh2_client', () => {
  entrypointEvaluated.value = true
  return { default: { getPublicPath: () => '/should/not/be/used' } }
})

import { getClientPublicPath } from '../../app/client-path.js'

describe('getClientPublicPath', () => {
  it('resolves the installed client/public directory', () => {
    const publicPath = getClientPublicPath()

    expect(basename(publicPath)).toBe('public')
    expect(basename(dirname(publicPath))).toBe('client')
    expect(existsSync(join(publicPath, 'client.htm'))).toBe(true)
  })

  it('does not evaluate the webssh2_client entrypoint', () => {
    getClientPublicPath()

    expect(entrypointEvaluated.value).toBe(false)
  })
})
