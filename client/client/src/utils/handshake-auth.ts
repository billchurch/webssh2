// client/src/utils/handshake-auth.ts
// Socket.IO `auth` payload carrying the gateway's handshake token.
//
// The gateway puts a token in the page's config block
// (`socket.token`). The client sends it back when it opens the socket;
// the gateway refuses browser handshakes without it unless the page's
// origin is listed in http.origins.

const TOKEN_PATTERN = /^[\w.-]{1,160}$/

export interface HandshakeAuth {
  token: string
}

/**
 * The `auth` option for io(): `{ token }` when the injected token is a
 * well-formed string, otherwise undefined (no auth payload is sent).
 */
export function resolveHandshakeAuth(
  injected: unknown
): HandshakeAuth | undefined {
  if (typeof injected !== 'string' || !TOKEN_PATTERN.test(injected)) {
    return undefined
  }
  return { token: injected }
}
