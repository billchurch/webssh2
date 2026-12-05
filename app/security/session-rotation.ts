// app/security/session-rotation.ts
// When an HTTP route stores credentials, the session gets a new id.
//
// A session id issued before login could have been planted in the victim's
// browser by another page of the same site. If the login stored the
// credentials under that id, whoever planted it could use them. So every
// route that stores or replaces credentials regenerates the session first
// (app/middleware/session-rotation.ts), and the new session carries over
// nothing from the old one: not its data, not its socket handshake token.
//
// A request that stores exactly the credentials the session already holds
// (a browser resending cached Basic Auth on every page load) keeps its id:
// whoever holds that id already had those credentials, and keeping it keeps
// the open tabs of the session working.

import { createHash, timingSafeEqual } from 'node:crypto'

/** The credential fields that identify a login, as stored in the session. */
const IDENTITY_FIELDS = ['username', 'password', 'privateKey', 'passphrase', 'credentialSource'] as const

/** The session flags that say which route stored the credentials. */
const METHOD_FIELDS = ['usedBasicAuth', 'authMethod'] as const

function readField(record: unknown, field: string): unknown {
  if (typeof record !== 'object' || record === null) {
    return undefined
  }
  const descriptor = Object.getOwnPropertyDescriptor(record, field)
  return descriptor?.value as unknown
}

function fingerprint(session: Readonly<Record<string, unknown>>): Buffer {
  const credentials = session['sshCredentials']
  const parts = [
    ...IDENTITY_FIELDS.map((field) => readField(credentials, field)),
    ...METHOD_FIELDS.map((field) => readField(session, field))
  ].map((value) => value ?? null)
  return createHash('sha256').update(JSON.stringify(parts)).digest()
}

function hasCredentials(session: Readonly<Record<string, unknown>>): boolean {
  const credentials = session['sshCredentials']
  return typeof credentials === 'object' && credentials !== null
}

/**
 * True unless the session already holds exactly the credentials about to be
 * stored (same username, secret, source and method). Host, port and term are
 * not compared: they say where to connect, not who logs in. Constant time
 * in the secret.
 * @param current - the session as it is now
 * @param incoming - the session fields the route is about to store
 * @pure
 */
export function needsSessionRotation(
  current: Readonly<Record<string, unknown>>,
  incoming: Readonly<Record<string, unknown>>
): boolean {
  if (!hasCredentials(current)) {
    return true
  }
  const merged = { ...current, ...incoming }
  return !timingSafeEqual(fingerprint(current), fingerprint(merged))
}
