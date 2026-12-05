// app/security/url-credentials.ts
// Credentials are not accepted in the query string of a page request.
//
// The bundled client used to read `password`, `privateKey` and `passphrase`
// from the address bar and log in on load. A link is enough to make a
// browser load a URL, and a GET navigation carries no Origin to check, so a
// link from any site could log the visitor in to a host and account the
// link names (login CSRF). The credential POST routes are protected by an
// origin check (ADR 0001); the GET page routes refuse credential
// parameters instead (ADR 0002, exception g).

/** Query parameters that carry a secret. Names as the client reads them. */
export const URL_CREDENTIAL_PARAMS = ['password', 'privateKey', 'passphrase'] as const

export type UrlCredentialParam = (typeof URL_CREDENTIAL_PARAMS)[number]

/** Answer to a page request whose query string carries a credential. */
export const URL_CREDENTIALS_REFUSED_MESSAGE =
  'Credentials are not accepted in the URL. Remove password, privateKey and passphrase ' +
  'from the link and enter them in the login form, or send them with a POST from an ' +
  'allowed origin (see docs/configuration/URL-PARAMETERS.md).'

/**
 * The credential parameters present in a raw query string, parsed the way
 * the browser client parses `location.search` (URLSearchParams), so no
 * encoding trick reaches the client that the check did not see. A
 * parameter counts even when its value is empty.
 * @param rawQuery - the query string, with or without the leading `?`
 * @pure
 */
export function findUrlCredentialParams(rawQuery: string): UrlCredentialParam[] {
  if (rawQuery === '' || rawQuery === '?') {
    return []
  }
  const params = new URLSearchParams(rawQuery)
  return URL_CREDENTIAL_PARAMS.filter((name) => params.has(name))
}

/**
 * The raw query string of a request URL (`/ssh/?a=b` gives `?a=b`), or
 * an empty string.
 * @pure
 */
export function rawQueryOf(url: string): string {
  const index = url.indexOf('?')
  return index === -1 ? '' : url.slice(index)
}
