// client/src/utils/handshake-auth.ts
// Socket.IO `auth` payload carrying the gateway's handshake token.
//
// The gateway puts a token in the page's config block
// (`socket.token`). The client sends it back when it opens the socket;
// the gateway refuses browser handshakes without it unless the page's
// origin is listed in http.origins.
//
// A page the gateway served without the session's stored login also has
// `socket.storedLogin: false`; the client sends that back too, so the
// socket asks for credentials instead of connecting with that login.

const TOKEN_PATTERN = /^[\w.-]{1,160}$/

export interface HandshakeAuth {
  token?: string
  storedLogin?: false
}

/**
 * The `auth` option for io(): `{ token }` when the injected token is a
 * well-formed string, plus `storedLogin: false` when the page declined the
 * stored login; undefined when there is neither (no auth payload is sent).
 */
export function resolveHandshakeAuth(
  injected: unknown,
  injectedStoredLogin?: unknown
): HandshakeAuth | undefined {
  const auth: HandshakeAuth = {}
  if (typeof injected === 'string' && TOKEN_PATTERN.test(injected)) {
    auth.token = injected
  }
  if (injectedStoredLogin === false) {
    auth.storedLogin = false
  }
  return Object.keys(auth).length === 0 ? undefined : auth
}
