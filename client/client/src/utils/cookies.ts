// client/src/js/utils/cookies.ts
import { createSignal } from 'solid-js'
import createDebug from 'debug'

const debug = createDebug('webssh2-client:cookies')

// Reactive cookie management
export const [basicAuthCookie, setBasicAuthCookie] = createSignal<
  string | null
>(null)

const BASIC_AUTH_PREFIX = 'basicauth='

export function getBasicAuthCookie(): string | null {
  const cookies = document.cookie.split(';')
  for (const raw of cookies) {
    const cookie = raw.replace(/^ +/, '')
    if (cookie.startsWith(BASIC_AUTH_PREFIX)) {
      const value = cookie.slice(BASIC_AUTH_PREFIX.length)
      setBasicAuthCookie(value)
      debug('Basic auth cookie found')
      return value
    }
  }
  setBasicAuthCookie(null)
  debug('No basic auth cookie found')
  return null
}

export function clearBasicAuthCookie(): void {
  document.cookie = 'basicauth=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/'
  setBasicAuthCookie(null)
  debug('Basic auth cookie cleared')
}
