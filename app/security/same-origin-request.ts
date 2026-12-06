// app/security/same-origin-request.ts
// Pure decision: may a state-changing GET (the logout routes
// /ssh/clear-credentials, /ssh/force-reconnect and /ssh/reauth) run for
// this request? The page routes GET /ssh/host/:host, /ssh/host/ and /ssh/
// use the same rule to decide whether they may clear the session's login,
// its recorded failure or its env vars; they serve their page either way
// (#721).
//
// Each route ends the session's login, and /ssh/clear-credentials also
// answers with `Clear-Site-Data: "cookies"`, which makes the browser delete
// every cookie of the gateway's registrable domain. An <img> or a link on
// any site can send a GET, so the routes run only for requests the browser
// marks as coming from the gateway's own pages or from the user (address
// bar, bookmark). Like ADR 0001, same-origin is read from Sec-Fetch-Site only.
//
// | # | Request                                        | Result |
// | 1 | Sec-Fetch-Site: same-origin                    | Accept |
// | 2 | Sec-Fetch-Site: none (typed URL, bookmark)     | Accept |
// | 3 | Sec-Fetch-Site: same-site / cross-site / other | Reject |
// | 4 | No Sec-Fetch-Site, Origin present              | Reject |
// | 5 | Neither header (curl, scripts, old browsers)   | Accept |
//
// Every current browser sends Sec-Fetch-Site to an HTTPS origin, and
// browsers honour Clear-Site-Data only from HTTPS origins, so the
// cross-site cookie wipe always reaches step 3. The logout itself is
// protected only where the browser sends Sec-Fetch-Site: on a plain-HTTP
// host name (not localhost), or in a browser without Fetch Metadata, a
// cross-site link reaches step 5 and ends the login. Cross-site
// subresources (<img>) carry no session cookie there (SameSite=Lax).

import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'

export type SameOriginAcceptStep = 'same-origin' | 'user-initiated' | 'no-browser-headers'

export type SameOriginRejectStep = 'cross-site' | 'unverified-origin'

export interface SameOriginRequest {
  readonly secFetchSite: string | undefined
  readonly origin: string | undefined
}

/**
 * Decide whether a state-changing GET may run (table above).
 * @pure
 */
export function evaluateSameOriginRequest(
  request: SameOriginRequest
): Result<SameOriginAcceptStep, SameOriginRejectStep> {
  const site = request.secFetchSite?.trim().toLowerCase()
  if (site === 'same-origin') {
    return ok('same-origin')
  }
  if (site === 'none') {
    return ok('user-initiated')
  }
  if (site !== undefined) {
    return err('cross-site')
  }
  if (request.origin !== undefined) {
    return err('unverified-origin')
  }
  return ok('no-browser-headers')
}

/**
 * True only when the browser itself says the request came from one of the
 * gateway's pages or from the user (`Sec-Fetch-Site: same-origin` or
 * `none`). Stricter than evaluateSameOriginRequest: without the header the
 * answer is no. Browsers send no Fetch Metadata to a plain-HTTP host name,
 * so there a cross-site link looks like a non-browser client.
 * @pure
 */
export function isGatewayOrUserNavigation(secFetchSite: string | undefined): boolean {
  const site = secFetchSite?.trim().toLowerCase()
  return site === 'same-origin' || site === 'none'
}
