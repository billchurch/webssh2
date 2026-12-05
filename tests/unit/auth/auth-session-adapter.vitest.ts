// tests/unit/auth/auth-session-adapter.vitest.ts
// persistRequestAuthEvent leaves an empty session alone when the event
// changes nothing, so an anonymous request creates no session.

import { describe, expect, it, vi } from 'vitest'
import { persistRequestAuthEvent } from '../../../app/auth/auth-session-adapter.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'

const config = createDefaultConfig()

describe('persistRequestAuthEvent', () => {
  it.each([
    ['cleared', { type: 'cleared' }],
    ['authSucceeded', { type: 'authSucceeded' }]
  ] as const)('does not touch an empty session for %s', async (_label, event) => {
    const reload = vi.fn()
    const save = vi.fn()
    const session: Record<string, unknown> = { reload, save }

    const result = await persistRequestAuthEvent({ session }, event, config, { onError: vi.fn() })

    expect(result).toBe('unchanged')
    expect(reload).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(Object.keys(session)).toEqual(['reload', 'save'])
  })

  it('still records a failure on an empty session', async () => {
    const session: Record<string, unknown> = {}

    const result = await persistRequestAuthEvent(
      { session },
      { type: 'authFailed' },
      config,
      { onError: vi.fn() }
    )

    expect(result).toBe('written')
    expect(session['authFailed']).toBe(true)
  })
})
