# Security Policy

## Supported Versions

We currently support only the latest released version of WebSSH2 with security updates.

| Version | Supported          |
| ------- | ------------------ |
| 6.x     | :white_check_mark: |
| < 6.0.0 | :x:                |

**We strongly recommend always using the latest release to ensure you have the most recent security patches and improvements.**

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report security vulnerabilities by:

**GitHub Security Advisories**: Use the [Security Advisories](https://github.com/billchurch/WebSSH2/security/advisories) feature to privately report vulnerabilities

### What to Include

Please include as much of the following information as possible:

- Type of vulnerability (e.g., authentication bypass, injection, etc.)
- Step-by-step instructions to reproduce the issue
- Affected version(s)
- Potential impact of the vulnerability
- Suggested fix (if available)

### What to Expect

- **Initial Response**: You can expect an initial response within 72 hours acknowledging receipt of your report
- **Status Updates**: We will keep you informed of our progress as we investigate and address the issue
- **Timeline**: We aim to release a security patch within 30 days for confirmed vulnerabilities, depending on complexity
- **Credit**: If you wish, we will credit you in the security advisory and release notes (unless you prefer to remain anonymous)

### Security Best Practices

When deploying WebSSH2:

- Always use HTTPS/TLS in production environments. WebSSH2 assumes it runs behind a TLS-terminating reverse proxy (see [Running behind a reverse proxy](#running-behind-a-reverse-proxy-httptrustproxy)); do not expose it directly over plain HTTP
- Implement proper authentication mechanisms
- Follow the principle of least privilege for SSH access
- Keep Node.js and all dependencies up to date
- Review and follow security guidance in our [documentation](README.md)
- Use environment variables for sensitive configuration (see [ENV_VARIABLES.md](docs/ENV_VARIABLES.md))

## Post-quantum readiness

NSA advisory PP-26-4956 asks for an immediate move to post-quantum
cryptography. The browser connection can be post-quantum today, with TLS
1.3 and hybrid ML-KEM key exchange at the reverse proxy. The SSH connection
from WebSSH2 to the target is classical only until the `ssh2` library gains
ML-KEM ([#676](https://github.com/billchurch/webssh2/issues/676)); its
strongest option is the `cnsa1` algorithm preset. A recorded SSH session is
therefore exposed to "harvest now, decrypt later"; isolate WebSSH2 and its
targets, restrict egress, and verify host keys.

See [Post-quantum readiness](docs/security/post-quantum.md) for the
advisory's six actions applied to WebSSH2, the TLS profiles, the SSH
presets and the roadmap.

## Default security posture

Several defaults ship intentionally permissive and are kept that way for
backward compatibility, and some settings copied from examples are just as
risky. Each is audited when the server starts and emits
warn-level structured logs (`event: security_posture`) until you harden
them. Review this section before exposing any deployment beyond a trusted
network.

### Host key verification is disabled by default

| Config key | Default | Exposure |
| --- | --- | --- |
| `ssh.hostKeyVerification.enabled` | `false` | The gateway accepts ANY SSH host key, so an attacker positioned between the gateway and the target can silently man-in-the-middle sessions and capture credentials |

To harden, enable verification (the `prompt` action gives users a
TOFU-style accept/reject decision for unknown keys):

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "unknownKeyAction": "prompt"
    }
  }
}
```

Or via environment variables:

```bash
WEBSSH2_SSH_HOSTKEY_ENABLED=true
WEBSSH2_SSH_HOSTKEY_UNKNOWN_ACTION=prompt
```

Additional notes:

- Pre-seed the server-side key store with `npm run hostkeys` so known
  hosts are pinned before first use
- Enabling verification covers socket-based SSH connections; some
  non-socket connection paths skip the verifier even when it is enabled,
  so do not treat it as covering every code path
- Full option reference:
  [Host Key Verification](docs/configuration/CONFIG-JSON.md#host-key-verification)

### SHA-1 and CBC algorithms are allowed by default

| Config key | Default | Exposure |
| --- | --- | --- |
| `ssh.algorithms` | Includes `diffie-hellman-group14-sha1`, `ssh-rsa`, `hmac-sha1`, `hmac-sha1-etm@openssh.com` and `aes256-cbc` | A target that offers nothing stronger negotiates them. A `security_posture` warning (`reason: ssh_weak_algorithms_allowed`) names each one at startup |

To harden, set `ssh.algorithms.preset` to `cnsa1` (or remove them from the
lists). To find the targets that still negotiate them first, enable
`ssh.algorithmAudit` (see
[SSH Algorithm Audit](docs/configuration/CONFIG-JSON.md#ssh-algorithm-audit-sshalgorithmaudit)).

### A session secret copied from the examples

| Config key | Default | Exposure |
| --- | --- | --- |
| `session.secret` | A random secret generated at each start when none is set | A secret copied from the WebSSH2 examples or documentation (such as `change-this-secret`) is public, so anyone can forge session cookies. A `security_posture` warning (`reason: session_secret_example_value`) is logged at startup when the secret is one of them |

To harden, set `WEBSSH2_SESSION_SECRET` to a random value, for example from
`openssl rand -hex 32`, and keep it in your secret store. The example
`docker-compose.yml` refuses to start until it is set.

### Content-Security-Policy is report-only by default

| Config key | Default | Exposure |
| --- | --- | --- |
| `csp.mode` | `report-only` | The CSP header is sent as `Content-Security-Policy-Report-Only` — browsers report violations but do **not** enforce the policy. A `security_posture` warning is logged at startup when mode is not `enforce` |

The CSP is configured through the `csp` block in `config.json` (or the `WEBSSH2_CSP_*` environment variables). Full reference: [CONFIG-JSON.md](docs/configuration/CONFIG-JSON.md#content-security-policy-csp) and [ENVIRONMENT-VARIABLES.md](docs/configuration/ENVIRONMENT-VARIABLES.md#content-security-policy).

**The three modes:**

- `off` — no CSP header is sent (not recommended)
- `report-only` (default) — `Content-Security-Policy-Report-Only` header collects violations without blocking anything; safe for rollout
- `enforce` — `Content-Security-Policy` header actively blocks violations

**Recommended rollout:**

1. Deploy with the default `report-only` mode
2. Monitor the structured `csp_violation` log events at `/ssh/csp-report`
3. Confirm only the expected legacy-inline-script violation appears (see below)
4. Set `csp.mode` to `enforce` (or `WEBSSH2_CSP_MODE=enforce`)

**`connect-src` derivation and the wildcard `http.origins` caveat:**

The CSP `connect-src` directive is built from `'self'`, concrete entries in `http.origins`, and the `csp.connectSrc` allowlist. The default `http.origins` value is `["*:*"]` — wildcards are not valid CSP source expressions and are dropped. With the default configuration, `connect-src` is therefore `'self'` only. For split client/gateway deployments (browser origin differs from the gateway origin), either:

- Set a concrete `http.origins` list: `["https://gw.example:8443"]`, or
- Add explicit socket URLs via `csp.connectSrc`: `["wss://gw.example:8443"]`

A `security_posture` warning is also logged when `enforce` mode is combined with wildcard `http.origins`.

**Violation reporting endpoint:**

`POST /ssh/csp-report` receives violation reports from browsers. It is intentionally unauthenticated so browsers can reach it without session cookies. The endpoint is per-IP intake rate-limited (default burst 10, steady-state ~10 requests/minute, throttled before the body is parsed), body-capped at 8 KB, and always returns `204`. It logs a structured `csp_violation` event, which is itself additionally rate-limited to 60 events/minute by the default logging controls. Operators should additionally rate-limit `POST /ssh/csp-report` at the reverse proxy or load balancer.

**No violations on a normal page load:**

Since 6.0.0 the server injects runtime config only through the inert `<script type="application/json" id="webssh2-config">` block, and the bundled client (6.0.0+) contains no executable inline script. A normal page load produces no `csp_violation` reports, and every report is logged at `warn` level. Custom client builds must read the JSON config block (client 5.1.0 or newer); the legacy `window.webssh2Config` inline script is no longer filled in.

### No target-host restrictions by default

| Config key | Default | Exposure |
| --- | --- | --- |
| `ssh.allowedSubnets` | `[]` (allow all) | Any authenticated client can ask the gateway to open an SSH connection to ANY reachable host/port — an open SSH proxy and SSRF pivot into internal networks and cloud metadata endpoints |
| `telnet.allowedSubnets` | `[]` (allow all) | Same exposure for telnet targets when `telnet.enabled` is `true` (telnet is disabled by default) |

To harden, restrict destinations to the CIDR ranges you actually serve:

```json
{
  "ssh": {
    "allowedSubnets": ["10.0.0.0/8", "192.168.1.0/24"]
  },
  "telnet": {
    "allowedSubnets": ["10.0.0.0/8"]
  }
}
```

Or via environment variables:

```bash
WEBSSH2_SSH_ALLOWED_SUBNETS="10.0.0.0/8,192.168.1.0/24"
WEBSSH2_TELNET_ALLOWED_SUBNETS="10.0.0.0/8"
```

Additional notes:

- Validation happens at connect time using DNS resolution of the
  requested host; there is no DNS-rebinding pinning between validation
  and connection (tracked separately)
- Prefer the narrowest CIDR ranges possible and pair them with
  network-level egress controls

### Server-configured credentials only reach `ssh.host`

When you set `user.name` together with `user.password` or `user.privateKey`
(or the matching `WEBSSH2_USER_*` variables), the gateway uses those
credentials for visitors who do not log in themselves. Since 6.0.0 they are
pinned to the configured `ssh.host` and `ssh.port`:

- `GET /ssh/host/<host>` and `?port=<n>` must name the configured host and
  port. Any other host or port gets `403 Forbidden` with the error
  `Server-configured credentials can only be used for the configured SSH host and port`.
  No SSH connection is opened.
- With `sso.enabled`, a `POST /ssh` or `POST /ssh/host/<host>` that falls
  back to the configured credentials follows the same rule for the path,
  body and query `host`/`port`.
- The socket never auto-connects with server-configured credentials to any
  other target.
- If `ssh.host` is not set, server-configured credentials are never used.

Visitors who send their own credentials (HTTP Basic Auth, a POST form with
`username` and `password`, or the login dialog) can still choose the host
and port, limited only by `ssh.allowedSubnets`.

The gateway refuses the request instead of silently dropping the configured
credentials and showing a login dialog. A refusal opens no connection to the
requested target at all and makes the misuse visible in logs and to the
caller.

An empty `ssh.allowedSubnets` still means "any destination" for
user-supplied credentials, even when server-configured credentials are set.
If you run a gateway with configured credentials, set `ssh.allowedSubnets`
to the configured host as well, so that no visitor can use the gateway to
reach other hosts:

```json
{
  "user": { "name": "kiosk", "password": "..." },
  "ssh": {
    "host": "10.0.0.5",
    "port": 22,
    "allowedSubnets": ["10.0.0.5/32"]
  }
}
```

## Running behind a reverse proxy (`http.trustProxy`)

By default the server ignores `X-Forwarded-For`, `X-Forwarded-Proto` and
`X-Forwarded-Host`. Behind a TLS-terminating proxy this means every request
looks like plain HTTP from the proxy's address: no `Strict-Transport-Security`
header, the `connect-src` variant that also allows `http://` and `ws://`, a
session cookie without `Secure`, and per-IP limits (such as the
`POST /ssh/csp-report` throttle) keyed on the proxy's address.

Set `http.trustProxy` (`WEBSSH2_HTTP_TRUST_PROXY`) to tell the server which
peers may set those headers. It is passed to Express's `trust proxy` setting.
When it is set, requests forwarded as HTTPS get HSTS, the strict CSP variant,
a `Secure` session cookie and an `https://` socket URL, and `req.ip` is the
client address the proxy reports.

| Value | Meaning |
| --- | --- |
| unset, `false`, `0` or `[]` (default) | Trust no proxy; behavior is unchanged |
| `["10.0.0.5", "10.1.0.0/16", "loopback"]` | Trust only these peers (recommended) |
| `1`, `2`, … | Trust that many hops in front of the server |
| `true` | Trust every peer |

> **Warning:** Do not use `true` (or a hop count) when clients can reach the
> gateway directly, bypassing the proxy. Any client could then send its own
> `X-Forwarded-Proto` and `X-Forwarded-For` headers, choose the IP address the
> server logs and rate-limits by, and make plain-HTTP requests look like HTTPS.
> Prefer a list of the proxy's own addresses, and make sure the proxy
> overwrites (not appends to) `X-Forwarded-Proto`.

`sso.trustedProxies` is not affected: it is always matched against the
address of the peer that opened the TCP connection, never against
`X-Forwarded-For`.

## Session cookie

**New id at login.** Every HTTP route that stores SSH credentials in the
session (a credential POST, SSO, HTTP Basic Auth on `/ssh/host/`, and the
server-configured `user.*` credentials) first gives the session a new id.
The old session is destroyed, nothing of it is carried over, and the page
gets a new Socket.IO handshake token, so a session id or token issued before
the login stops working. A browser that resends the same Basic Auth
credentials on every page load keeps its session id, so open tabs keep
working; other credentials get a new id.

The socket's `authenticate` event never stores credentials in the session
(only the `authFailed` flag), so a session id planted before a login typed
into the form gives nothing to whoever planted it. A socket cannot give
the browser a new cookie, so this is what protects that path.

**Two session cookies.** Cookies are not isolated by port, and a page on a
sibling subdomain can set a cookie for the parent domain, so another page
of the same site can add a second `webssh2.sid` cookie next to the
gateway's own (for example with `Path=/ssh`, which the browser sends
first). When a request, or a Socket.IO handshake, carries the session
cookie more than once, the gateway uses none of them: the request gets a
new, empty session. The response also expires copies at the request's
longer paths and parent domains.

**`__Host-` prefix (opt-in).** Set `session.name`
(`WEBSSH2_SESSION_NAME`) to a name that starts with `__Host-`, such as
`__Host-webssh2.sid`, to make browsers refuse the cookie from any other
host and require `Secure`, `Path=/` and no `Domain`. The gateway then always
marks the cookie `Secure`, so it needs HTTPS through a proxy listed in
`http.trustProxy`; without it no cookie is set and a `security_posture`
warning (`reason: session_cookie_prefix_needs_https`) is logged at start.
It is not the default because the gateway serves plain HTTP itself and
only knows a request came over HTTPS through a trusted proxy: with the
prefix on by default, every plain-HTTP deployment and every proxied one
without `http.trustProxy` would lose its sessions on upgrade. It does not
stop a page on another port of the same host name, which can still set a
`__Host-` cookie; give the gateway a host name of its own.

**Logout from another site.** `/ssh/clear-credentials` answers with
`Clear-Site-Data: "cookies"`, which deletes every cookie of the gateway's
registrable domain. It runs only for the gateway's own pages
(`Sec-Fetch-Site: same-origin`), a URL the user opened (`none`) or a
non-browser client (no `Sec-Fetch-Site` and no `Origin`); a request another
site causes gets `403`. Browsers send `Sec-Fetch-Site` to every HTTPS
origin, and honour `Clear-Site-Data` only over HTTPS. `/ssh/reauth` and
`/ssh/force-reconnect` still clear the gateway's own credentials on a
top-level cross-site navigation (the `SameSite=Lax` cookie is sent then);
they do not send `Clear-Site-Data`. Over plain HTTP browsers send no
`Sec-Fetch-Site`, so a cross-site link can still clear the gateway's own
credentials there (but not other cookies: `Clear-Site-Data` needs HTTPS).

**Planted session with credentials.** A page that can set the gateway's
cookie (another port of the same host name, a sibling subdomain, or a
network attacker on plain HTTP) can still plant a session that holds the
attacker's own login in a browser that has no gateway cookie yet; the
browser then auto-connects to the attacker's host. The `__Host-` prefix
stops sibling subdomains, and a host name of its own for the gateway, over
HTTPS, stops the rest.

## Login link CSRF

A page that logs in by itself (`/ssh/host/...` with cached HTTP Basic Auth
or the server-configured credentials) reads `env` and the header
parameters from its query only for `Sec-Fetch-Site: same-origin` or
`none`. Without the header they are ignored: browsers send it only to
HTTPS, `localhost` and loopback origins, so over plain HTTP under a host
name a cross-site link cannot be told from a non-browser client. A link on
another site still logs in, but cannot set the session's environment
variables or header text. Non-browser clients and plain-HTTP deployments
lose query `env`/header on these pages.

A page request whose query string carries `password`, `privateKey` or
`passphrase` gets `400` (see
[URL Parameters](docs/configuration/URL-PARAMETERS.md#credentials-are-not-accepted-in-the-url)).
The bundled client used to log in on load with them, so a link from any
site could put a visitor in a terminal on a host and account of the link's
choice, and a GET carries no `Origin` for `http.allowedPostOrigins` to
check. A link may still name the host, port and username; the user then
types the password.

## Name resolution limits

A login that names its target by host name resolves it once, before it
connects, and connects to the addresses it got (with `allowedSubnets`, to
the first allowed one). Logins by IP address resolve nothing. A name is
looked up in this order:

1. **The hosts file** (`/etc/hosts`), as nsswitch's `files dns` does. The
   file is cached and read again when it changes (checked at most once a
   second). Names match without case, and all IPv4 and IPv6 addresses and
   aliases count. A name listed there asks no resolver at all, so it keeps
   working when DNS fails.
2. **Short names and `localhost`** (single-label names such as `sshd-pw` or
   Kubernetes service names) go to the system resolver, `dns.lookup`
   (getaddrinfo), which applies the `resolv.conf` search domains and
   nsswitch.
3. **Other names** are resolved with c-ares (`dns.promises.Resolver`, A and
   AAAA queries), which runs on the event loop rather than libuv's small
   thread pool and is cancelled at the deadline. A name c-ares reports as
   not existing (`ENOTFOUND`, `ENODATA`) is tried once more with the system
   resolver.

| Limit | Default | Config (env) |
| --- | --- | --- |
| c-ares queries running per client (IPv4 address, or IPv6 /64) | 4 | `dns.maxPerClient` (`WEBSSH2_DNS_MAX_PER_CLIENT`) |
| c-ares queries running in total | 64 | `dns.maxInFlight` (`WEBSSH2_DNS_MAX_IN_FLIGHT`) |
| Lookups waiting for c-ares | 256 in total, 32 per client | fixed |
| System resolver lookups running | 2 in total, 1 per client | `dns.fallbackMaxInFlight` (`WEBSSH2_DNS_FALLBACK_MAX_IN_FLIGHT`) |
| Lookups waiting for the system resolver | 128 in total, 32 per client | fixed |
| Wait for one name, waiting included | 10 s | `dns.timeoutMs` (`WEBSSH2_DNS_TIMEOUT_MS`) |
| One c-ares attempt / attempts per name server | 5 s / 2 | `dns.attemptTimeoutMs`, `dns.tries` |

A lookup that finds every slot busy waits in a first-in, first-out queue;
when a slot frees, the first waiter whose client is under its running
limit gets it. A lookup is refused at once ("too many lookups in progress,
try again shortly") only when its queue, or its client's share of it, is
full. It fails with "lookup timed out" when its deadline passes, waiting
included. So many users behind one address (NAT, or a proxy not listed in
`http.trustProxy`) can log in at the same time; they only wait their turn.

getaddrinfo runs on libuv's thread pool, which gives it at most half of
its threads, and cannot be cancelled. Each system resolver lookup holds its
slot until getaddrinfo returns, even after the user got an answer. The
default of 2 matches half of the default pool of 4. For heavy use of short
names, raise `UV_THREADPOOL_SIZE` (set in the environment before the
process starts) and `dns.fallbackMaxInFlight` together.

The client address is the TCP peer, or the address a proxy in
`http.trustProxy` reports; with `trustProxy: true` a client can choose it,
so list the proxy's addresses instead. Per-address limits cannot separate
users who share an address: an attacker behind the same address as its
victims can make their logins by name wait up to `dns.timeoutMs`.

## Process-level error handling

Every client socket event is validated before it reaches a handler, and each
handler catches its own errors, so a malformed message gets an error reply
instead of reaching the process level. As a last resort the server also
installs process handlers (`app/process-guards.ts`):

| Event | Behavior |
| --- | --- |
| `unhandledRejection` | Logged as `process_error`; the server keeps serving |
| `uncaughtException` | Logged as `process_error`; the server exits with code 1 after a short flush delay |

The server exits on an uncaught exception because Node.js does not guarantee
consistent state after one, and a half-working gateway is worse than a clean
restart. Run the server under a supervisor that restarts it: a Docker or
Compose restart policy (`--restart unless-stopped`), systemd `Restart=always`,
or a Kubernetes Deployment.

## Release signing and provenance

Images on Docker Hub and GHCR are signed with cosign (keyless, GitHub OIDC)
and carry SLSA build provenance, and so does the release tarball, whose
Sigstore bundle is a release asset. The `.sha256` asset only detects
corruption. To check an image or tarball before you deploy it, see
[Verifying releases](docs/security/verifying-releases.md); the design is
[ADR 0014](docs/adr/0014-keyless-signatures-and-provenance-for-releases.md).

## Client bundle provenance

The browser client is built from source in this repository, in the same
commit as the server: `client/` is an npm workspace, and `npm run build`
builds it into `dist/public` before compiling the server. The server serves
that directory and nothing else; it never imports client code, and both the
static mounts and the dynamic `client.htm` response read from it.

Until 6.x served the in-repo build, the client came from the separate
`webssh2_client` npm package, and CI verified that package's bundle against
the client project's attested release checksums. That cross-repo check
(`scripts/verify-client-bundle.ts`, the `verify-client-bundle` CI job and the
pre-push check in `docker-publish.yml`) was retired with the package: the
bundle no longer crosses a repository or registry boundary, so it has no
external release to verify against.

What covers the client now:

- **Same review and checks as the server.** Client source, its lockfile
  entries (in the root `package-lock.json`) and its build configuration are
  reviewed in the same pull requests, and `ci.yml` lints, typechecks, builds
  and tests both.
- **Dependency gates.** `npm audit --audit-level=high`, the client audit gate
  (`client/scripts/audit-gate.mjs`), Trivy and GitHub Dependency Review run
  over the whole lockfile, and `npm audit signatures` verifies registry
  signatures across the dependency tree in `build-lint-test`.
- **Built inside the image.** The Docker builder stage builds the client from
  the checked-out source. Lifecycle scripts are disabled for the install, but
  the build tooling itself (Vite, Rolldown, Tailwind and their plugins) runs
  during the build, as it did in the client repository's CI before the fold.
  The controls on that code are the lockfile, the seven-day quarantine, the
  audit gates and registry signatures. The tooling (all of the workspace's
  `devDependencies`) is pruned and never reaches the runtime image, which
  carries only the built `dist/public`; the image build fails if the main
  client build packages survive the prune.
- **No write token during the release build.** `release-please.yml` builds
  and packages the release tarball in a job with a read-only token and no
  stored credentials, and a separate job uploads it to the release.
- **Banner from the commit, not the clock.** The bundle banner carries the
  commit sha and commit date (`GIT_SHA` / `GIT_COMMIT_DATE` in the image
  build, else git, else fixed defaults), never the build time, so builds of
  one commit with the same sha string give the same bundle. The short sha's
  length can differ between clones, so builds from different checkouts can
  differ in the banner.

## Docker image build inputs

Every input the image build fetches is pinned, and checked against a hash
recorded in the repository or in the lockfile:

- **Base image and Dockerfile frontend by digest.** `BASE_IMAGE` and the
  `# syntax=docker/dockerfile:1.7@sha256:…` line both carry a digest.
  Renovate opens a PR for each digest change, held for seven days, and none
  merges on its own.
- **npm dependencies through the lockfile.** `npm ci --ignore-scripts`
  checks each tarball against the lockfile's integrity hash, and no lifecycle
  script runs.
- **better-sqlite3 compiled from source.** Its install script would run
  `prebuild-install`, which downloads a prebuilt `better_sqlite3.node` from
  GitHub with no checksum that the lockfile covers. The deps stage compiles
  it instead, from the sources in the npm tarball (SQLite's amalgamation
  included), against the base image's own Node headers, so node-gyp downloads
  nothing. The build fails if a prebuilt slips through. The compiler toolchain
  stays in the deps stage; the runtime image gets only the compiled addon.
- **The npm CLI by SHA-256.** The runtime stage fetches the pinned npm
  release with `npm pack` and checks it against `NPM_SHA256` before
  installing it. To bump npm, change `NPM_VERSION` and `NPM_SHA256` together
  (`npm pack npm@<version>`, then `sha256sum` the `.tgz`, and compare it with
  the registry's `dist.integrity`).
- **Alpine packages** come from Alpine's signed repositories.

## Credential POST CSRF protection

WebSSH2 accepts credentials on four POST routes, so that an outside
portal can post a login into the gateway:

- `POST /ssh` and `POST /ssh/host/:host`
- `POST /telnet` and `POST /telnet/host/:host`

These requests are cross-site by design, so they cannot carry a CSRF
token. Instead, WebSSH2 checks the `Origin` and `Sec-Fetch-Site` headers
that the browser sets, against an allowlist that you configure. The
reasons for this design are in
[ADR 0001](docs/adr/0001-origin-allowlist-for-credential-posts.md).

### Default risk

| Config key | Default | Exposure |
| --- | --- | --- |
| `http.allowedPostOrigins` | unset | **With this option unset and `sso.enabled` off, cross-site credential POSTs are accepted.** Any web page can make a visitor's browser POST a username, password and host of the attacker's choice (login CSRF). The visitor then gets a terminal on a host and account that the attacker controls, and anything they type there goes to the attacker |

The default stays permissive so that an upgrade does not break existing
portal integrations. If you do not post credentials from another site,
or you know which sites do, set the allowlist.

### When the check runs

The check runs on the four routes above, and on no other route, when
either of these is true:

- `http.allowedPostOrigins` is not empty
- `sso.enabled` and `sso.csrfProtection` are both `true`

When neither is true, the routes accept every POST, as before.

When `sso.enabled` is `true`, two kinds of request skip the check:

- requests whose TCP peer address is in `sso.trustedProxies` (never
  matched against `X-Forwarded-For`, even with `http.trustProxy` set)
- requests that carry the `x-apm-username` or `x-apm-session` header

A cross-site HTML form cannot set custom headers, and `fetch()` cannot
set them on a cross-site request without passing a CORS preflight,
which WebSSH2 does not grant on these routes. So the header bypass does
not weaken the CSRF protection.

The `trustedProxies` bypass is different: it looks only at the TCP peer,
before any browser header. A proxy that relays browser requests (a
reverse proxy, or an access gateway such as BIG-IP APM in front of
WebSSH2) is the peer of every request it forwards, so listing it turns
the check off for all of them, cross-site form posts included: a page on
any site could then post a username, password and host of its choosing
through the proxy, and the victim's browser would open a terminal on that
host. List only proxies that make their own server-to-server POSTs, or
that refuse cross-site credential POSTs themselves. Behind a relaying
proxy, leave `sso.trustedProxies` empty and list the portal's origin in
`http.allowedPostOrigins`.

### Decision table

The rules are evaluated in this order. The first match wins.

| # | Request | Result |
| --- | --- | --- |
| 1 | `Sec-Fetch-Site: same-origin` | Accept |
| 2a | `Origin: null` | Reject |
| 2b | `Origin` listed in `allowedPostOrigins` | Accept |
| 2c | `Origin` present, not listed | Reject |
| 3 | Neither `Origin` nor `Sec-Fetch-Site` present | Accept (debug log) |
| 4 | Anything else | Reject |

The same rules, one row per header combination:

| `Origin` | `Sec-Fetch-Site` | Step | Result |
| --- | --- | --- | --- |
| any or absent | `same-origin` | 1 | Accept |
| `null` | absent, `same-site`, `cross-site` or `none` | 2a | Reject |
| listed | absent, `same-site`, `cross-site` or `none` | 2b | Accept |
| not listed (or malformed) | absent, `same-site`, `cross-site` or `none` | 2c | Reject |
| absent | absent | 3 | Accept |
| absent | `same-site` | 4 | Reject |
| absent | `cross-site` | 4 | Reject |
| absent | `none` | 4 | Reject |

Notes:

- With `sso.csrfProtection` on and an empty allowlist, step 2b can never
  match. Only same-origin POSTs (and the SSO bypasses) pass.
- Same-origin is detected only from `Sec-Fetch-Site`. WebSSH2 never
  compares `Origin` with `Host`, because that gives the wrong answer
  behind a TLS-terminating proxy.
- Step 3 exists because every current browser sends `Origin` on a
  cross-site POST. A request with neither header comes from curl, a
  script or another server, and cannot carry a victim's cookies.

### Allowlist entries

Each entry must be a bare origin, `scheme://host[:port]`, with an `http`
or `https` scheme. Matching ignores case and the scheme's default port
(`:443` for https, `:80` for http), so `HTTPS://Portal.Example.com:443`
matches `https://portal.example.com`. One trailing `/` is accepted and
removed.

The server refuses to start if an entry has a path, query string,
fragment or user info, uses a wildcard (`*`), is `null`, or uses another
scheme. The error names the bad entry. Enter internationalized host
names in their `xn--` (punycode) form.

```json
{
  "http": {
    "allowedPostOrigins": ["https://portal.example.com"]
  }
}
```

```bash
WEBSSH2_HTTP_ALLOWED_POST_ORIGINS="https://portal.example.com"
```

### Rejections

A rejected POST gets `403` with the body `{"error":"Forbidden"}`. The
server logs a `policy_block` event at warn level, with
`reason: post_origin_<step>` and the route, `Origin`, `Sec-Fetch-Site`
and step in the event details. The posted body, which holds the
credentials, is never logged.

### Examples

**An outside portal.** A login page at `https://portal.example.com`
posts a form to `https://ssh.example.com/ssh/host/server1`. Set:

```bash
WEBSSH2_HTTP_ALLOWED_POST_ORIGINS="https://portal.example.com"
```

The browser sends `Origin: https://portal.example.com` and
`Sec-Fetch-Site: same-site` or `cross-site`. Step 2b accepts it. A form
on any other site is rejected at step 2c.

**SSO behind a trusted proxy.** An access proxy at `10.0.0.5`
authenticates users and forwards their POST to WebSSH2:

```bash
WEBSSH2_SSO_ENABLED=true
WEBSSH2_SSO_CSRF_PROTECTION=true
WEBSSH2_SSO_TRUSTED_PROXIES="10.0.0.5"
```

Requests from `10.0.0.5`, and requests with the `x-apm-username` header,
skip the check. A cross-site form posted straight to WebSSH2 from
another site is rejected; one relayed through `10.0.0.5` is not, so this
setup is safe only when the proxy makes the POST itself (see above). If users also post from a portal page, add its
origin to `WEBSSH2_HTTP_ALLOWED_POST_ORIGINS`.

**A curl or script integration.** A script posts credentials:

```bash
curl -X POST https://ssh.example.com/ssh/host/server1 \
  -d username=deploy -d password="$PASSWORD"
```

curl sends neither `Origin` nor `Sec-Fetch-Site`, so step 3 accepts it
whatever the allowlist holds. If the script sets an `Origin` header,
that origin must be on the list.

## Security Disclosure Policy

- **Private Disclosure**: We request that you give us reasonable time to address the issue before public disclosure
- **Coordinated Disclosure**: We will coordinate with you on the disclosure timeline
- **Public Advisory**: Once a fix is released, we will publish a security advisory detailing the vulnerability, the fix, and assigning credit.

Thank you for helping keep WebSSH2 and its users secure!

## Solid-js and Seroval vulnerability assessment

As of 2026-01-27, we evaluated the following vulnerabilities affecting our client dependencies:

### CVE-2026-23737 (Seroval RCE)

| Aspect            | Status                                           |
| ----------------- | ------------------------------------------------ |
| Affected versions | seroval < 1.4.1                                  |
| Our version       | seroval@1.5.0 (transitive via solid-js)          |
| Status            | **Not vulnerable** - already on patched version  |

This vulnerability affects the `fromJSON` and `fromCrossJSON` functions in client-to-server transmission scenarios, requiring Solid Start server functions to exploit.

**Why we are not affected:**

- The browser client (`client/`, formerly `webssh2_client`) is a plain Solid.js SPA, not a Solid Start application
- No `"use server"` directives or server functions are used
- All client-server communication uses Socket.IO's native JSON serialization
- seroval is only a transitive dependency and is not directly imported or used

### CVE-2025-27109 (Solid-js XSS)

| Aspect             | Status                                          |
| ------------------ | ----------------------------------------------- |
| Vulnerability type | Cross-site Scripting (XSS)                      |
| Status             | **Not vulnerable** - safe coding patterns used  |

**Why we are not affected:**

- No `innerHTML` or `dangerouslySetInnerHTML` usage in the codebase
- All JSX uses Solid.js safe text binding
- Terminal output is rendered through xterm.js which safely handles escape sequences

### CVE-2026-33671 (picomatch ReDoS in bundled npm)

| Aspect             | Status                                                                          |
| ------------------ | ------------------------------------------------------------------------------- |
| Vulnerability type | Regular Expression Denial of Service (ReDoS) via crafted extglob patterns       |
| Affected versions  | picomatch < 4.0.4 (also fixed in 3.0.2 and 2.3.2)                               |
| Our exposure       | picomatch 4.0.3 bundled inside the global `npm` shipped in `node:22-alpine`     |
| Path on disk       | `/usr/local/lib/node_modules/npm/node_modules/picomatch` (in the runtime image) |
| Status             | **Not exploitable** — bundled `npm` is never executed at runtime                |

**Why we are not affected:**

- The container's `ENTRYPOINT` is `tini` and `CMD` is `node dist/index.js`.
- The application never invokes `npm`, `npx`, or any code path that loads
  `picomatch` from the global npm install. There is no shell exec of `npm`,
  no `child_process.spawn('npm', ...)`, and no library in our production
  dependency closure that pulls picomatch.
- An attacker would need code execution inside the container to reach
  picomatch — at which point ReDoS is the least of our concerns.

**Mitigation status:**

- **Resolved 2026-07-28**: the Dockerfile runtime stage now upgrades the
  bundled npm to a pinned `npm@11.18.0`, which vendors picomatch 4.0.4
  (patched). The `.trivyignore` entry has been removed.

### CVE-2026-14257 (brace-expansion DoS in bundled npm)

| Aspect             | Status                                                                         |
| ------------------ | ------------------------------------------------------------------------------ |
| Vulnerability type | Denial of Service via unbounded expansion length (out-of-memory crash)         |
| Affected versions  | brace-expansion <= 5.0.7 (fixed in 5.0.8, published 2026-07-23)                |
| Our exposure       | brace-expansion 5.0.7 vendored inside the pinned global `npm@11.18.0`          |
| Path on disk       | `/usr/local/lib/node_modules/npm/node_modules/brace-expansion` (runtime image) |
| Status             | **Not exploitable** — bundled `npm` never processes attacker-controlled globs  |

**Why we are not affected:**

- The container's `ENTRYPOINT` is `tini` and `CMD` is `node dist/index.js`;
  the application never invokes `npm` or loads code from the global npm
  install.
- The only supported use of `npm` inside the container is the operator-run
  `npm run hostkeys:prod` host-key CLI, which executes first-party
  package.json scripts. No attacker-controlled glob patterns reach npm's
  brace-expansion.
- As of 2026-07-28 no published npm release vendors brace-expansion 5.0.8
  (the fix postdates every npm release), so no upgrade path exists yet.

**Mitigation status:**

- The Dockerfile runtime stage pins `npm@11.18.0`, which already remediates
  the more severe bundled-npm findings (tar CVE-2026-59873 CRITICAL /
  CVE-2026-59874 HIGH, sigstore CVE-2026-48815 HIGH).
- The `.trivyignore` file suppresses this single CVE for the Trivy image
  scan gate so unrelated image regressions still fail the build.
- Re-evaluate on each npm release: bump the pinned npm version in the
  Dockerfile once a release vendors brace-expansion >= 5.0.8, then remove
  the `.trivyignore` entry.

### GHSA-mh99-v99m-4gvg (brace-expansion 1.x in dev toolchain, npm audit)

| Aspect             | Status                                                                        |
| ------------------ | ----------------------------------------------------------------------------- |
| Vulnerability type | Denial of Service via unbounded expansion length (same root as CVE-2026-14257)|
| Affected versions  | advisory range <= 5.0.7; only 5.0.8 listed as patched as of 2026-07-28        |
| Our exposure       | brace-expansion 1.1.16 via `minimatch@3` inside the eslint dev toolchain      |
| Status             | **Remediated 2026-07-28** — eslint toolchain upgraded; vulnerable copy removed|

**Why we are not affected:**

- The vulnerable copy exists only under `@eslint/config-array`,
  `@eslint/eslintrc`, and `eslint-plugin-node` — all devDependencies. It is
  absent from the production install (`npm ci --omit=dev`) and the Docker
  image.
- Lint glob patterns are first-party (eslint config), not attacker input.
- No patched 1.x release of brace-expansion exists, and overriding the 1.x
  copy with 2.x/5.x breaks minimatch@3 at runtime (the CommonJS default
  export was replaced by a named `expand` export). Upstream backports for the
  2.x/3.x lines landed 2026-07-27/28, but the advisory range remained a
  blanket `<= 5.0.7`, so npm audit would flag them regardless.

**Remediation (2026-07-28):** upgraded the lint toolchain to `eslint@10.7.0`
(with `@eslint/js@10.0.1`, `@typescript-eslint/*@8.64.0`,
`eslint-plugin-unicorn@71.1.0`) and replaced the unmaintained
`eslint-plugin-node` with `eslint-plugin-n@18.2.2`. eslint 10 drops
`@eslint/eslintrc` and uses `minimatch@^10.2.5` → `brace-expansion@5.0.8`
throughout, removing every vulnerable copy from the tree; `npm audit` reports
0 vulnerabilities. Versions were chosen to also satisfy the 14-day
new-release quarantine (all published on or before 2026-07-14).

---

## August 2026 npm audit findings (socket.io-parser, nanoid, brace-expansion)

As of 2026-08-18, `npm audit --audit-level=high` reported three HIGH
advisories. All were remediated the same day under the CVE exception to the
14-day quarantine; each fix version was verified against its maintainer and
publish date before adoption.

### GHSA-2m8v-j782-fhvr (socket.io-parser zero-attachment memory exhaustion)

| Aspect             | Status                                                                        |
| ------------------ | ----------------------------------------------------------------------------- |
| Vulnerability type | Memory exhaustion via crafted binary packets declaring zero attachments       |
| Affected versions  | 4.0.0 – 4.2.6                                                                 |
| Our exposure       | **Production** — `socket.io@4.8.3` → `socket.io-parser`; our own `overrides` pinned 4.2.6 |
| Status             | **Remediated 2026-08-18** — override bumped to 4.2.7 (published 2026-07-15)   |

This is the only production-path finding. Any WebSocket client able to reach
the Socket.IO endpoint could send the malformed packet, so it was treated as
directly exploitable. `socket.io`'s own `~4.2.4` range resolves to 4.2.7
naturally; the override is retained to make the floor explicit.

### GHSA-2v37-7h3g-55p8 (nanoid infinite loop with zero-size custom generator)

| Aspect             | Status                                                                        |
| ------------------ | ----------------------------------------------------------------------------- |
| Vulnerability type | Denial of Service — custom generators loop indefinitely when `size` is 0      |
| Affected versions  | < 3.3.18                                                                      |
| Our exposure       | Dev toolchain only — `vitest` → `vite` → `postcss` → `nanoid@3.3.16`          |
| Status             | **Remediated 2026-08-18** — new `overrides` pin `nanoid@3.3.18` (published 2026-08-07) |

Not present in the production install (`npm ci --omit=dev`) or the Docker
image. postcss's own floor (`^3.3.16`) is satisfied by the vulnerable
version, so an explicit override was required to force the bump.

### GHSA-rgw5-rvv9-x895 (brace-expansion DoS via unbounded intermediate arrays)

| Aspect             | Status                                                                        |
| ------------------ | ----------------------------------------------------------------------------- |
| Vulnerability type | Denial of Service — bypass of the CVE-2026-14257 mitigation                   |
| Affected versions  | 4.0.0 – 5.0.8                                                                 |
| Our exposure       | Dev toolchain only — `eslint-plugin-sonarjs` → `minimatch@10.2.6` → `brace-expansion@5.0.8` |
| Status             | **Remediated 2026-08-18** — lockfile refreshed to 5.0.9 (published 2026-07-30) |

Same posture as GHSA-mh99-v99m-4gvg above: devDependency only, lint glob
patterns are first-party. No override needed — 5.0.9 sits inside minimatch's
existing `^5.0.8` range.

---

## October 2026 npm audit findings (proxy-addr, engine.io, qs, vitest, brace-expansion, source-map-js)

As of 2026-10-06, `npm audit` reported 8 advisories (1 CRITICAL, 3 HIGH,
4 MODERATE); 5 were on the production path. The lockfile was regenerated with
`npm install --before=2026-09-22` so every resolved version honors the 14-day
quarantine. The single exception is `source-map-js@1.2.2` (HIGH, published
2026-09-30), adopted under the CVE exception after verifying the publisher
(`7rulnik`, same maintainer as 1.2.1) and reviewing the tarball diff (bounds
on section offsets only; no new imports, network calls, or lifecycle scripts).

Dependabot PR #576 was closed rather than merged: it bumped `vitest` to the
5.x major (published < 14 days) while leaving `@vitest/coverage-v8` on 4.x,
which broke `npm ci` with `ERESOLVE`.

### GHSA-jqcg-44mw-7w3h (proxy-addr IP spoofing via IPv4-mapped IPv6 trust subnet)

| Aspect | Status |
| --- | --- |
| Vulnerability type | IP spoofing — IPv4-mapped IPv6 addresses match IPv4 trust subnets |
| Affected versions | 1.1.0 – 2.0.7 (CRITICAL) |
| Our exposure | **Production** — `express@5.2.1` → `proxy-addr@2.0.7` |
| Status | **Remediated 2026-10-06** — lockfile refreshed to 2.0.8 (published 2026-09-15) |

Not exploitable in our default configuration: the server sets Express
`trust proxy` only when `http.trustProxy` is configured (unset by default), so
`proxy-addr` trusts no hops and `req.ip` is always the socket peer address. Patched regardless because it is on the production path.
2.0.8 sits inside Express's `~2.0.7` range; no override needed.

### GHSA-2gc4-cqfq-p2gv (Engine.IO protocol revision mismatch DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service via protocol revision mismatch |
| Affected versions | 6.6.0 – 6.6.9 (HIGH) |
| Our exposure | **Production** — `socket.io@4.8.3` → `engine.io@6.6.9` |
| Status | **Remediated 2026-10-06** — new `overrides` pin `engine.io@6.6.10` (published 2026-09-03) |

Reachable by any client that can open a Socket.IO connection, so treated as
directly exploitable. Pinned to 6.6.10 rather than 6.6.11 (published
2026-09-24, inside the quarantine window).

### GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g (qs array-limit bypass, isBuffer DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Array-limit bypass via bracket-key comma parsing; DoS via attacker-controlled `isBuffer` |
| Affected versions | < 6.16.0 (MODERATE) |
| Our exposure | **Production** — `express` / `body-parser` → `qs`; our own `overrides` pinned 6.15.2 |
| Status | **Remediated 2026-10-06** — override bumped to 6.16.0 (published 2026-08-29) |

### GHSA-82fw-gwwq-j7x9 (Vitest path traversal via @vitest/mocker redirect mock)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Arbitrary file read via mock redirect |
| Affected versions | 2.1.0 – 4.1.10 (MODERATE) |
| Our exposure | Dev toolchain only — `vitest`, `@vitest/coverage-v8`, `@vitest/mocker` |
| Status | **Remediated 2026-10-06** — pinned `vitest` and `@vitest/coverage-v8` to 4.1.11 (published 2026-08-18) |

### GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p, GHSA-q2hr-2g5m-vwhr (brace-expansion DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Stack exhaustion / quadratic-time expansion |
| Affected versions | 4.0.0 – 5.0.10 (HIGH) |
| Our exposure | Dev toolchain only — `eslint-plugin-sonarjs` → `minimatch` → `brace-expansion@5.0.9` |
| Status | **Remediated 2026-10-06** — lockfile refreshed to 5.0.12 (published 2026-09-14) |

### GHSA-68fv-2mgg-jv7q (source-map-js indexed source-map DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Event-loop DoS via huge indexed source-map section offsets |
| Affected versions | 1.0.0 – 1.2.1 (HIGH) |
| Our exposure | Dev toolchain only — `vitest` → `vite` → `postcss` / `magicast` → `source-map-js` |
| Status | **Remediated 2026-10-06** — lockfile refreshed to 1.2.2 under the CVE exception (see above) |

Only first-party source maps are processed, so practical exposure was nil.

### GHSA-587h-7wmj-h5pm, GHSA-r825-w8mm-5pxw, GHSA-698v-4r3x-3vcv (launch-editor in vite)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Editor-launch command injection and Windows path checks in the `launch-editor` code bundled by the vite dev server |
| Affected versions | vite 8.0.0 – 8.1.5 (one HIGH, two MODERATE; published 2026-10-20) |
| Our exposure | Dev toolchain only — `vitest` → `vite`. The project never runs the vite dev server, and vite is not in the runtime image |
| Status | **Remediated 2026-10-20** — the stale `vite` override was dropped in #589, so `vitest` now resolves the patched `vite` 8.3.3 |

## December 2026 npm audit findings (engine.io, cross-spawn, ws)

On 2026-12-01 (UTC) two advisories made `npm audit --audit-level=high` fail on
`main`. engine.io 6.6.12 is 12 days old, outside the 7-day quarantine, so it
needs no exception. cross-spawn 7.1.0 is 3 days old, inside the quarantine,
and was adopted under the CVE exception. Both releases were checked before
adoption:

- **engine.io 6.6.12** (published 2026-11-19, outside the quarantine) was published by GitHub Actions
  trusted publishing, approved by `darrachequesne` (the Socket.IO maintainer
  who approved 6.6.10), with SLSA provenance. The tarball diff from 6.6.10
  touches only `build/` (server, socket, userver, uWS polling), the README and
  `wrapper.mjs`. It adds no dependencies, no lifecycle scripts and no network
  or process calls. The upgrade fix attaches the `error` handler to the
  upgrade socket at once, instead of only inside the destroy timeout.
- **cross-spawn 7.1.0** (published 2026-11-28, inside the quarantine; CVE exception) was published by `satazor`,
  the package's sole maintainer, who also published 7.0.6. The diff touches
  only `lib/parse.js`, `lib/util/escape.js`, `lib/util/readShebang.js`, the
  README and `package.json` (the `files` list and jest config). It adds no
  dependencies or lifecycle scripts. The fix escapes batch-file commands and
  arguments for `cmd.exe` and rejects line breaks. 7.1.2 was also available
  within eslint's `^7.0.6` range, but the override pins the release the
  advisory names as fixed rather than a newer one.

### GHSA-v775-f652-7rv6 / CVE-2026-137200 (Engine.IO DoS via unhandled upgrade error)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: an error on a WebSocket upgrade socket goes unhandled and crashes the process |
| Affected versions | < 6.6.12 (HIGH) |
| Our exposure | **Production**: `socket.io@4.8.3` → `engine.io@6.6.10`, pinned by our own `overrides` |
| Status | **Remediated 2026-12-01**: `overrides` bumped to `engine.io@6.6.12` |

Reachable by any client that can reach the Socket.IO endpoint, so treated as
direct exploit exposure (24-hour SLA).

### GHSA-ghv9-86vm-4v8m / CVE-2026-137199 (cross-spawn command injection with batch files on Windows)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Command injection when spawning `.bat` / `.cmd` files through `cmd.exe` on Windows |
| Affected versions | 7.0.0 – 7.0.6 and < 6.0.7 (CRITICAL) |
| Our exposure | Dev toolchain only: `eslint` → `cross-spawn@7.0.6`. Not in the runtime image, and only exploitable on Windows |
| Status | **Remediated 2026-12-01**: new `overrides` pin `cross-spawn@7.1.0` |

Practical exposure was nil: eslint spawns no batch files with untrusted
arguments, and CI and the Docker image run on Linux.

### GHSA-37g9-w4hg-h9qr (ws memory exhaustion via unbounded automatic pongs)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: a peer floods Ping frames while not reading, so the server buffers automatic Pong replies until it runs out of memory |
| Affected versions | 8.0.0 – < 8.23.0, < 7.5.14, < 6.2.7, < 5.2.8 (HIGH) |
| Our exposure | **Production**: `socket.io@4.8.3` → `engine.io@6.6.12` and `socket.io-adapter@2.5.8` → `ws@8.21.1` (dev: the client workspace's `socket.io-client` → `engine.io-client@6.6.8` → the same `ws`) |
| Status | **Remediated 2026-12-02**: new `overrides` pin `ws@8.23.0` |

The advisory was published 2026-12-01 and made `npm audit --audit-level=high`
fail on `main`. ws is webssh2's live WebSocket server and `autoPong` is on by
default, so any client that can reach the Socket.IO endpoint can trigger it:
treated as direct exploit exposure (24-hour SLA). No released engine.io or
socket.io-adapter accepts ws 8.23 (both still ask for `~8.21.0`), so an exact
override is the fix. ws 8.23.0 keeps the 8.x API; it adds the
`maxPendingAutoPongs` option (default 60) and terminates a connection that
exceeds it.

**ws 8.23.0** (published 2026-11-12, outside the quarantine, so no exception is
needed) was checked before adoption. It was published to npm by `lpinca`, the
package's sole maintainer, and its `gitHead` (`d3872194`) is the `8.23.0` tag
of `websockets/ws`, whose GitHub release (by `lpinca`) describes this fix. The
tarball's `index.js`, `wrapper.mjs` and `lib/` are byte-identical to that tag,
and it has no lifecycle scripts and no new dependencies. The changes from
8.22.0 are bug fixes and two performance changes in `lib/`, plus the security
commit `ace7248f`, which counts pending automatic pongs and terminates the
socket past the limit. 8.23.1 (2026-11-27) is still inside the quarantine; the
override pins the release the advisory names as fixed.

## December 2026 Dependabot highs (engine.io 6.6.13, cross-spawn 7.1.1)

Assessed 2026-12-04. Dependabot raised two HIGH alerts on `main`. Both fix
versions are inside the 7-day quarantine and were adopted under the HIGH-CVE
exception, after these checks:

- **engine.io 6.6.13** (published 2026-11-23) was published by GitHub Actions
  trusted publishing, approved by `darrachequesne` (the Socket.IO maintainer
  who approved 6.6.12). Its GitHub release `engine.io@6.6.13` lists the two
  body fixes (`f0df2892`, bound polling request chunk buffering; `9adc438d`,
  a timeout for polling request bodies) and the move of `ws` to `^8.23.0`.
  The tarball diff from 6.6.12 touches only `build/` and `package.json`. It
  adds no dependencies and no lifecycle scripts.
- **cross-spawn 7.1.1** (published 2026-11-28) was published by `satazor`, the
  package's sole maintainer, who also published 7.1.0. Its `gitHead`
  (`f408280b`) is the `v7.1.1` tag of `moxystudio/node-cross-spawn`. The diff
  from 7.1.0 touches only `lib/parse.js`, `lib/util/escape.js`,
  `lib/util/resolveCommand.js`, the README and `package.json` (a `prepare`
  script, which npm does not run for a registry install, and dev tooling). It
  adds no dependencies. The fix quotes the command for `cmd.exe`, strips
  double quotes from it, and uses the child's `PATHEXT`.

After the change `npm audit --audit-level=high` passes (11 LOW findings
remain, none HIGH or CRITICAL).

### GHSA-c8pq-854x-25q2 (Engine.IO memory exhaustion via chunked polling bodies)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: a long-polling POST body sent in many small chunks is buffered without bound |
| Affected versions | < 6.6.13 (HIGH) |
| Our exposure | **Production**: `socket.io@4.8.3` → `engine.io@6.6.12`, pinned by our own `overrides`. Affected, but mitigated |
| Status | **Remediated 2026-12-04**: `overrides` bumped to `engine.io@6.6.13` |

webssh2 already counted the TCP reads of every polling request body and
dropped the request past 256 reads before login, 2,048 after
(`app/services/pre-login-limit.ts`), so a direct connection could not hold
more than that many pieces per request. The upstream fix moves the bound into
Engine.IO itself (`maxBufferedChunks`, default 10,000, and a 30-second
`httpRequestBodyTimeout`).

Engine.IO 6.6.13 also moved a polling transport's `maxHttpBufferSize` into
the transport's own `opts`. The pre-login limit now sets the body size there
(and `maxBufferedChunks` to the same 256 / 2,048 reads), so a login still
raises the limit on a long-polling connection. Without that, a logged-in
polling client's paste over the pre-login size (128 KiB by default) would
have been refused. The read-counting wrapper still applies to 6.6.13 and
stays as a backstop.

### GHSA-w3gc-668g-rf8f (cross-spawn command injection on Windows)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Command injection through the command name when spawning through `cmd.exe` on Windows |
| Affected versions | >= 7.0.0, < 7.1.1 and < 6.0.8 (HIGH) |
| Our exposure | Dev toolchain only: `eslint` → `cross-spawn@7.1.0`. Not in the runtime image, and only exploitable on Windows. Not affected |
| Status | **Remediated 2026-12-04**: `overrides` bumped to `cross-spawn@7.1.1` |

The project builds, tests and runs on Linux and macOS, and eslint spawns no
commands built from untrusted input; updated under the HIGH exception anyway.
7.1.2 is also out, but the override pins the release the advisory names as
fixed.

## December 2026 Dependabot moderates (qs, vitest, minimatch, glob)

Assessed 2026-12-03. Six MODERATE Dependabot alerts were open on `main`
(30-day patch target). All six are fixed; none is left for dismissal. Every
fix version is older than the 7-day quarantine, so no exception was needed.
The lockfile was refreshed with `npm install --before=2026-11-26`, so
transitive packages resolve to releases outside the quarantine too:
`path-scurry` stays at 3.0.0 (2026-10-27), not 3.0.1 to 3.0.3 (2026-11-28 and
2026-11-29). After the change, `npm audit` reports 0 vulnerabilities.

Each release was checked before adoption:

- **qs 6.16.1** (2026-10-14) was published by `ljharb`, who also published 6.16.0,
  with an npm registry signature. The diff from
  6.16.0 touches only `lib/` (`parse.js`, `stringify.js`, `utils.js`), the
  tests, `dist/qs.js`, the docs and devDependencies in `package.json`. It
  adds no runtime dependencies and no lifecycle scripts.
- **vitest / @vitest/mocker / @vitest/coverage-v8 4.1.12** (2026-10-15) were
  published by GitHub Actions trusted publishing from `vitest-dev/vitest`,
  with SLSA provenance. The `@vitest/mocker` diff touches only `dist/` and
  the lockstep `@vitest/*` versions in `package.json`. The 4.1.12 release
  also moves `chai` from 6.2.2 to 6.3.0 (2026-09-30), which is inside
  `@vitest/expect`'s `^6.2.2` range.
- **minimatch 11.0.8** (2026-11-11) and **glob 14.0.6** (2026-11-12) were
  published by GitHub Actions trusted publishing from `isaacs/minimatch` and
  `isaacs/node-glob` (sole maintainer `isaacs`), with SLSA provenance. Neither
  adds a lifecycle script. minimatch 11 replaces regular-expression matching
  with a new dependency, `@isaacs/nonrecursive-glob-match` 1.1.0 (2026-11-05,
  `isaacs`, no dependencies). glob 14 moves to `minimatch ^11` and
  `path-scurry ^3`.

Neither minimatch nor glob has a fix on the major version that our
dependencies ask for (`^10` and `^13`), so both are exact `overrides` outside
their parents' ranges. They stay only because the toolchain works unchanged on
them. `lint` (including the client workspace's eslint and `html-validate`),
`lint:sonar`, `typecheck` and `test` pass. The `lint` and `lint:sonar`
warnings are identical to `main`. `html-validate` still finds
`client/client/src/index.html` and fails on a deliberately broken probe page.
Drop each override once its parents accept the fixed major.

### GHSA-6pq8-jhm2-2vcw (qs.stringify comma-format DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: `qs.stringify` with `arrayFormat: 'comma'` throws an uncaught `TypeError` on array elements with a non-callable own `toString` |
| Affected versions | 6.7.0 – 6.16.0 (MODERATE) |
| Our exposure | **Production**: `express` / `body-parser` → `qs@6.16.0`, pinned by our own `overrides` (which `body-parser`'s `^6.16.1` had outgrown) |
| Status | **Remediated 2026-12-03**: `overrides` bumped to `qs@6.16.1` |

Not exploitable here: express and body-parser only parse with qs, and
webssh2 never calls `qs.stringify`. Patched anyway because qs is on the
production path.

### GHSA-qxg6-89mg-rqv8, GHSA-xp26-3454-mjgp (Vitest mock registration code injection, Windows redirect bypass)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Code injection via unauthenticated manual mock registration; Windows backslash traversal that bypasses the redirect allowlist fixed in GHSA-82fw-gwwq-j7x9 |
| Affected versions | `@vitest/mocker` 2.1.0-beta.7 to < 4.1.12, and 4.1.11 for the bypass (MODERATE) |
| Our exposure | Dev toolchain only: `vitest@4.1.11` → `@vitest/mocker@4.1.11`. Not in the runtime image |
| Status | **Remediated 2026-12-03**: `vitest` and `@vitest/coverage-v8` pinned to 4.1.12 together |

Tests run only in CI (on Linux) and on developer machines, never against untrusted mock requests, so
practical exposure was nil.

### GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 (minimatch escape() mismatch, globparts amplification DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | `minimatch.escape()` output matches more or less than the literal input; DoS through globparts amplification |
| Affected versions | 7.4.0 – 11.0.7 and 7.0.0 to < 11.0.1 (MODERATE) |
| Our exposure | Dev toolchain only: `eslint`, `@eslint/config-array`, `@typescript-eslint/typescript-estree`, `eslint-plugin-sonarjs` and `glob` → `minimatch@10.2.6` (one hoisted copy, shared with the client workspace). Not in the runtime image |
| Status | **Remediated 2026-12-03**: new `overrides` pin `minimatch@11.0.8` |

Practical exposure was nil: the patterns are the repo's own lint globs and
ignore lists, not untrusted input.

### GHSA-qxr8-q827-836c (glob ignore patterns lack the braceExpandMax limit)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: `ignore` patterns skip the `braceExpandMax` limit applied to the main pattern |
| Affected versions | 13.0.5 – 14.0.5 (MODERATE) |
| Our exposure | Dev toolchain only: the client workspace's `html-validate` → `glob@13.0.7`. Not in the runtime image |
| Status | **Remediated 2026-12-03**: new `overrides` pin `glob@14.0.6` |

Practical exposure was nil: `html-validate` gets only the repo's own pattern
and no untrusted ignore patterns.

---

## Bundled-npm findings in the runtime image (Trivy, 2026-08-18)

Trivy's image scan (`docker-image-scan` CI job) began flagging two HIGH CVEs
on 2026-08-18. Both live under
`/usr/local/lib/node_modules/npm/node_modules/` — the global `npm@11.18.0`
pinned by the Dockerfile runtime stage — not in the application dependency
tree. As of 2026-08-18 no published npm release (latest checked: 11.19.0,
2026-07-29) vendors the fixed versions, so there is no upgrade path yet. Both
are suppressed in `.trivyignore` with the assessments below.

### CVE-2026-69152 (brace-expansion DoS bypass in bundled npm)

| Aspect             | Status                                                                         |
| ------------------ | ------------------------------------------------------------------------------ |
| Advisory           | GHSA-rgw5-rvv9-x895 (published 2026-08-03)                                     |
| Vulnerability type | Denial of Service via unbounded intermediate arrays (bypasses CVE-2026-14257 fix) |
| Affected versions  | 4.0.0 – 5.0.8 (fixed in 5.0.9, published 2026-07-30)                           |
| Our exposure       | brace-expansion 5.0.7 vendored inside the pinned global `npm@11.18.0`          |
| Status             | **Not exploitable** — same rationale as CVE-2026-14257 above                   |

The application's own copy (dev toolchain, via minimatch) was moved to 5.0.9
the same day — see the August 2026 npm audit section above. Only the bundled
npm copy remains, and the container never invokes npm on attacker-controlled
glob patterns.

### CVE-2026-69192 (ip-address SSRF in bundled npm)

| Aspect             | Status                                                                         |
| ------------------ | ------------------------------------------------------------------------------ |
| Advisory           | GHSA-mwp4-54f8-5fhr (published 2026-08-03)                                     |
| Vulnerability type | Inconsistent leading-zero octet parsing → SSRF / trust-boundary bypass         |
| Affected versions  | < 10.3.1 (fixed in 10.3.1, published 2026-07-25)                               |
| Our exposure       | ip-address 10.2.0 vendored inside `npm@11.18.0` via `socks-proxy-agent` → `socks` |
| Status             | **Not exploitable** — code path only runs when npm uses a SOCKS proxy         |

**Why we are not affected:**

- `ip-address` is not a dependency of webssh2; it exists in the image solely
  as npm's SOCKS proxy support. The application (`node dist/index.js`) never
  loads code from `/usr/local/lib/node_modules/npm`.
- The only in-container npm use is the operator-run `npm run hostkeys:prod`,
  which does not talk to a registry or proxy.
- `socks@2.8.9` declares `ip-address@^10.1.1`, so a future npm release that
  refreshes its lockfile will pick up 10.3.1 automatically.

**Re-evaluate on each npm release:** bump the Dockerfile `npm@11.18.0` pin
once a release vendors brace-expansion >= 5.0.9 and ip-address >= 10.3.1,
then remove both `.trivyignore` entries (and CVE-2026-14257's).

**Resolved 2026-10-06:** the npm pin moved to 11.20.0, which vendors
brace-expansion 5.0.9 and ip-address 10.5.0. The CVE-2026-14257,
CVE-2026-69152 and CVE-2026-69192 entries were removed from `.trivyignore`.

---

## Bundled-npm and base-image findings in the runtime image (Trivy, 2026-10-06)

On 2026-10-06 the `docker-image-scan` job reported 6 HIGH findings: OpenSSL
in the Alpine base image, and `brace-expansion`, `tar` and `undici` vendored
inside the global `npm@11.18.0`.

| CVE | Package | Fixed in | Resolution |
| --- | --- | --- | --- |
| CVE-2026-14456 | `libcrypto3`, `libssl3` 3.5.7-r0 | 3.5.8-r0 | **Fixed** — base image digest bumped (see below) |
| CVE-2026-73566 | `tar` 7.5.19 (bundled npm) | 7.5.21 | **Fixed** — npm pin 11.18.0 → 11.20.0 (vendors tar 7.5.22) |
| CVE-2026-102276, CVE-2026-102278 | `brace-expansion` 5.0.9 (bundled npm) | 5.0.10 / 5.0.11 | **Suppressed** in `.trivyignore` — no npm release vendors the fix |
| CVE-2026-19534 | `undici` 6.28.0 (bundled npm) | 6.28.1 | **Suppressed** in `.trivyignore` — no npm release vendors the fix |

**Base image:** `node:22-alpine` digest moved from `sha256:e58326d0…` (Node
22.22.3, OpenSSL 3.5.7-r0) to `sha256:0a7108bf…` (Node 22.23.3, Alpine
3.24.2, OpenSSL 3.5.8-r0), built 2026-09-23. That is one day inside the
14-day quarantine and is adopted under the HIGH-CVE exception: it is a Docker
Official Image, and the change is the routine upstream rebuild.

**npm pin:** 11.20.0 was published 2026-09-22 (14 days, quarantine
satisfied) by the npm CLI team, with no install scripts. 11.21.0
(2026-09-30) was checked and vendors the same vulnerable `brace-expansion`
and `undici`, so moving past the quarantine would not have cleared anything.

**Why the suppressed findings are not exploitable:**

- The application (`node dist/index.js`) never loads code from
  `/usr/local/lib/node_modules/npm`. The only in-container npm use is the
  operator-run `npm run hostkeys:prod`, which runs a first-party script.
- `brace-expansion` is only reached through npm's own glob handling of
  first-party patterns; no attacker-controlled input reaches it.
- `undici`'s flaw is in WebSocket subprotocol handling. npm never opens
  WebSocket connections.

**Re-evaluate on each npm release:** bump the Dockerfile npm pin
(`NPM_VERSION` and `NPM_SHA256`) once a release vendors
brace-expansion >= 5.0.11 and undici >= 6.28.1, then remove the three
`.trivyignore` entries.

**Resolved 2026-11-30:** the npm pin moved to 11.21.2, which vendors
brace-expansion 5.0.12 and undici 6.29.1. The CVE-2026-102276,
CVE-2026-102278 and CVE-2026-19534 entries were removed from `.trivyignore`.
See "Bundled-npm undici findings in the runtime image (2026-11-30)".

---

## Node.js 22.23.4 runtime and CA bundle update (2026-10-26)

**Fixed in 6.0.1.** Pull the 6.0.1 Docker image, or later, to get both fixes
below.

This is a Docker image fix. Both issues are in the Node.js binary and the
system trust store that ship in the base image, not in WebSSH2's own code. If
you run WebSSH2 on your own Node.js, update Node.js to 22.23.4, 24.22.1 or
26.12.1 (or later) and update your OS `ca-certificates` package.

| Item | Detail |
| --- | --- |
| Released in | 6.0.1 (2026-10-26) |
| Issues | CVE-2026-111497 (Node.js, fixed in 22.23.4 / 24.22.1 / 26.12.1); eMudhra intermediate CA distrust |
| Affected component | Node.js runtime and CA bundle in the Docker image (Node 22.23.3), not WebSSH2 code |
| Exposure | **Affected** — Docker images for 6.0.0 and earlier shipped Node 22.23.3 |
| Resolution | **Fixed in 6.0.1** — base image moved to Node 22.23.4 with a refreshed CA bundle |

**Reverse proxy deployments:** a TLS-terminating proxy in front of WebSSH2 is
the expected deployment, but on its own it does not remove exposure to
CVE-2026-111497. Most proxies pass request bodies through unchanged, so the
gateway still decodes them. Upgrade to 6.0.1.

The trust store change only affects outbound TLS connections that WebSSH2
makes, such as syslog over TLS. It does not change the TLS that browsers see,
which the proxy terminates.

**Base image:** `node:22-alpine` digest moved from `sha256:0a7108bf…` (Node
22.23.3, Alpine 3.24.2, `ca-certificates-bundle` 20260909-r0) to
`sha256:fe4f6d74…` (Node 22.23.4, Alpine 3.24.3, `ca-certificates-bundle`
20261020-r0, OpenSSL 3.5.9-r0), built 2026-10-21. That is inside the 14-day
quarantine and is adopted under the HIGH-CVE exception: it is a Docker
Official Image, and the change is the upstream Node security release.

**CA bundle:** the same Node release and Alpine `ca-certificates-bundle`
20261020-r0 remove the eMudhra roots distrusted after the October 2026
intermediate CA incident. The runtime stage now also runs
`apk upgrade ca-certificates-bundle` so the system store tracks Alpine's
latest bundle between digest bumps.

**Other pins:** CI workflows use `node-version: '^22.23.4'`, and
`engines.node` is `^22.23.4 || ^24.22.1 || >=26.12.1`.

---

## Dependency and bundled-npm findings (2026-10-26)

On 2026-10-26 `npm audit --audit-level=high` and the `docker-image-scan`
job reported three HIGH findings.

| Advisories | Package | Fixed in | Resolution |
| --- | --- | --- | --- |
| CVE-2026-111181, GHSA-27r3-jxmh-p828 | `body-parser` 2.3.0 | 2.4.0 | **Fixed** — bumped to 2.4.0 |
| CVE-2023-54404, GHSA-mrhx-c7xc-m3w5 | `zod` 4.4.3 | 4.6.6 | **Fixed** — bumped to 4.6.6 |
| CVE-2026-109869 | `undici` 6.28.0 (bundled npm) | 6.29.1 | **Suppressed** in `.trivyignore` — no npm release vendors the fix |

**Quarantine:** `body-parser` 2.4.0 was published 2026-10-22, inside the
14-day quarantine, and is adopted under the HIGH-CVE exception. It was
published by the Express maintainers through npm trusted publishing (GitHub
OIDC). It raises `content-type` to 2.1.0 (2026-08-13, quarantine satisfied).
`zod` 4.6.6 was published 2026-10-11 (quarantine satisfied).

**Why the suppressed finding is not exploitable:** npm 11.21.1 and 12.2.1,
the latest releases, both vendor `undici` 6.29.0. Inside npm, `undici` is only
used by node-gyp to download Node headers when compiling native addons. The
runtime image never compiles addons, and the application never loads code from
`/usr/local/lib/node_modules/npm`.

**Re-evaluate on each npm release:** bump the Dockerfile npm pin
(`NPM_VERSION` and `NPM_SHA256`) once a release vendors `undici` >= 6.29.1,
then remove the `.trivyignore` entry.

**Resolved 2026-11-30:** the npm pin moved to 11.21.2, which vendors
`undici` 6.29.1. The CVE-2026-109869 entry was removed from `.trivyignore`.

---

## Bundled-npm undici findings in the runtime image (2026-11-30)

On 2026-11-30 the `docker-image-scan` job on the 6.0.2 release PR
([#608](https://github.com/billchurch/webssh2/pull/608)) reported two
HIGH findings in `undici` 6.28.0, vendored inside the global `npm@11.20.0`
that the Dockerfile runtime stage installs.

| CVE | Package | Fixed in | Resolution |
| --- | --- | --- | --- |
| CVE-2026-109383 (certificate validation bypass) | `undici` 6.28.0 (bundled npm) | 6.29.1, 7.30.1, 8.12.2 | **Fixed** — npm pin 11.20.0 → 11.21.2 (vendors undici 6.29.1) |
| CVE-2026-87018 (DoS via TLS renegotiation) | `undici` 6.28.0 (bundled npm) | 6.29.1, 7.30.1, 8.12.2 | **Fixed** — same npm pin bump |

**npm pin:** 11.21.2 was published 2026-11-04 (26 days, quarantine
satisfied) by `martinrrm`, a listed maintainer of the `npm` package, with no
install lifecycle scripts (only `prepack`, which does not run on install). The
published tarball vendors `undici` 6.29.1, `brace-expansion` 5.0.12,
`tar` 7.5.22, `sigstore` 4.1.1 and `ip-address` 10.7.5. Its `engines.node` is
`^20.17.0 || >=22.9.0`, which the Node 22.23.4 base image satisfies.
11.21.3 (2026-11-18) vendors the same `undici` and `brace-expansion`; it
differs only in patch bumps of `@npmcli/arborist`, `@npmcli/config` and some
`libnpm*` packages, so the older, longer-quarantined release was chosen.

The same bump also fixes every earlier bundled-npm suppression
(CVE-2026-102276, CVE-2026-102278, CVE-2026-19534, CVE-2026-109869), so
`.trivyignore` now has no active entries.

**Application dependencies:** `package-lock.json` has no `undici` package,
only `undici-types` (TypeScript type definitions with no runtime code), so
the application's own tree is not affected.

**Older release images:** the 6.0.1 and earlier Docker images still carry
npm 11.20.0 and its `undici` 6.28.0. That copy is only loaded by npm itself:
the application never imports from `/usr/local/lib/node_modules/npm`, and the
only in-container npm use, `npm run hostkeys:prod`, runs
`node dist/scripts/host-key-seed.js` without npm making any network request,
so neither the TLS certificate check nor TLS renegotiation is reached. The
fixed images ship with the next release.

---

## Base-image and bundled-npm tar findings (2026-12-02)

On 2026-12-02 the required `docker-image-scan` job on
[#633](https://github.com/billchurch/webssh2/pull/633) failed on HIGH findings
that come from the runtime image rather than from that PR
([run 46964264615](https://github.com/billchurch/webssh2/actions/runs/46964264615/job/143760619450)):
seven in Alpine packages of the pinned `node:22-alpine` digest, and 17 in
`tar` 7.5.22, which is vendored inside the global `npm@11.21.2` that the
runtime stage installs. Tracked in
[#634](https://github.com/billchurch/webssh2/issues/634).

### Alpine packages

| CVE | Package | Fixed in | Resolution |
| --- | --- | --- | --- |
| CVE-2026-140044 (BusyBox httpd information disclosure) | `busybox`, `busybox-binsh`, `ssl_client` 1.37.0-r31 | 1.37.0-r32 | **Fixed**: `apk upgrade` in the runtime stage |
| CVE-2026-107494 (OpenSSL QUIC DoS, unbounded frame queueing) | `libcrypto3`, `libssl3` 3.5.9-r0 | 3.5.10-r0 | **Fixed**: same `apk upgrade` |
| CVE-2026-124709 (OpenSSL QUIC DoS, stream memory leak) | `libcrypto3`, `libssl3` 3.5.9-r0 | 3.5.9-r2 | **Fixed**: same `apk upgrade` (3.5.10-r0) |

The newest `node:22-alpine` digest on 2026-12-02
(`sha256:1314fb30…`, Alpine 3.24.4) still ships `busybox` 1.37.0-r31 and
`openssl` 3.5.9-r0, so a digest bump would not clear them. The runtime stage
now runs `apk upgrade --no-cache` for these five packages next to
`ca-certificates-bundle`. These are HIGH CVE fixes, so the quarantine is
waived. `apk policy` in the built image shows each upgraded version coming
from Alpine's own `https://dl-cdn.alpinelinux.org/alpine/v3.24/main`, the only
repositories configured in the image (`main` and `community`). Practical
exposure was low: the image runs no BusyBox `httpd`, and nothing in it speaks
QUIC. Renovate's next digest bump will carry the same versions, and the
upgrade line can be trimmed then.

### Bundled-npm `tar` 7.5.22

| CVE | GHSA | Fixed in | Class |
| --- | --- | --- | --- |
| CVE-2026-140234 | GHSA-wpwg-r92p-fjjh | 8.0.0 | NUL-byte name truncation: name differentials, async crash |
| CVE-2026-140235 | GHSA-rgjp-p5j7-w36x | 8.0.0 | PAX header parsed by newline: record dropping, forged fields |
| CVE-2026-140236 | GHSA-qv2w-fc3h-pm27 | 8.0.0 | PAX/GNU size framing differential |
| CVE-2026-140238 | GHSA-mpg7-vg3p-wc3m | 8.0.0 | PAX newline injection: entry-attribute forgery |
| CVE-2026-140239 | GHSA-ffhw-4r4q-5cwv | 8.0.0 | Global PAX header injects `linkpath`, bypassing strict mode |
| CVE-2026-140240 | GHSA-7c32-79xj-j3jp | 8.0.2 | Path-reservation bookkeeping exhausts memory or CPU |
| CVE-2026-140241 | GHSA-72fp-85cc-g945 | 8.0.0 | Uncaught exception on a zstd magic header without native zstd |
| CVE-2026-140242 | GHSA-ph3c-p786-j4rp | 7.5.24 | Non-finite PAX size: entry loss, uncaught exception |
| CVE-2026-140244 | GHSA-mhqm-9wj8-w7r4 | 8.0.0 | Symlink containment bypass (nested symlink + `..`) |
| CVE-2026-140245 | GHSA-jmj2-9c5q-vw73 | 8.0.0 | Symlink containment bypass (entry path ending in `/.`) |
| CVE-2026-140246 | GHSA-hqgx-p3r3-2cfg | 8.0.0 | Symlink escape via backslash separator |
| CVE-2026-140247 | GHSA-gvrf-jx37-rjv5 | 8.0.0 | Lexical symlink check: `..` after an in-archive symlink |
| CVE-2026-140248 | GHSA-6wwr-g865-f46r | 8.0.0 | Nested symlink target escapes the extraction root |
| CVE-2026-140249 | GHSA-4pf9-5fpx-xmr6 | 8.0.0 | Symlink chain escapes the extraction directory |
| CVE-2026-140250 | GHSA-3wwj-8j6r-q339 | 8.0.0 | Chained symlinks escape the extraction directory |
| CVE-2026-140251 | GHSA-98v3-7xjr-fg83 | 8.0.0 | Async extraction deadlock on self-relative `linkpath` |
| CVE-2026-140252 | GHSA-25mm-r35j-6hgm | 8.0.0 | `UnpackSync` never completes after a failing entry |
| CVE-2026-140230 | GHSA-xm6h-2993-3ch9 | 8.0.0 | Quadratic memory in `PathReservations.getDirs()` (not yet in Trivy's DB) |
| CVE-2026-140231 | GHSA-9hmx-4f52-v64x | 8.0.0 | Decompression buffered without backpressure (not yet in Trivy's DB) |

All are HIGH. Resolution: **suppressed** in `.trivyignore`, because no npm
release vendors a fixed `tar` yet.

**No fixed npm release:** `tar` 8.0.0 was published 2026-11-28. The newest
npm releases, 11.21.3 and 12.2.3 (`latest`), both from 2026-11-18, vendor
`tar` 7.5.22 (checked in their `npm pack` tarballs); every npm line declares
`tar@^7.5.22`. No 7.5.24 backport has been vendored either.

**Why none is exploitable in the image:** every advisory needs node-tar to
parse or extract an attacker-supplied archive. The only `tar` in the image is
npm's own copy at `/usr/local/lib/node_modules/npm/node_modules/tar`; the
application's `node_modules` has none, and the application never imports from
npm's directory. npm uses `tar` only to pack and unpack package tarballs
(`install`, `ci`, `pack`, `publish`, the cache). The only supported
in-container npm use is the operator's `npm run hostkeys:prod`, which runs
`node dist/scripts/host-key-seed.js` and reads no tarball. Running it requires
`docker exec` access to the container, which already exceeds anything a
malicious archive could gain, and no code path in the image fetches or
extracts untrusted tarballs. The two DoS findings not yet in Trivy's database
(CVE-2026-140230, CVE-2026-140231) share this exposure and are suppressed with
the rest, so a Trivy DB update does not break the gate again.

**Re-evaluate on each npm release:** once an npm release that vendors
`tar` >= 8.0.2 clears the quarantine (or sooner, under the CVE exception),
bump the Dockerfile npm pin and remove the 19 `tar` entries from
`.trivyignore`.

---

## Withdrawn demo TLS key in the nginx example (2026-12-03)

From [98882eb](https://github.com/billchurch/webssh2/commit/98882ebfb997a1747396b0a286ce0f14d3dee21a)
(2025-10-03) until [#641](https://github.com/billchurch/webssh2/issues/641),
`examples/nginx/` shipped a TLS key pair: `privkey.pem`, an RSA 2048 key, and
`fullchain.pem`, a self-signed certificate for
`CN=localhost, O=WebSSH2, OU=Dev`, valid until 2028-01-06, SHA-256 fingerprint
`1C:1F:84:BD:09:99:55:11:03:E7:4A:AB:D0:C0:C6:EC:EC:09:7F:4E:10:28:3D:06:F6:B0:8D:93:53:E2:58:36`.
SonarCloud's secret scanner flagged the key (`secrets:S6706`).

| | |
| --- | --- |
| Affected component | `examples/nginx/` only; neither the npm package nor the Docker images contain it |
| Vulnerable | No for WebSSH2 itself: no WebSSH2 code, npm package or image uses the pair. Yes for two kinds of example users. (1) A deployment that served the example's pair served TLS with a key anyone can read, so its TLS gave no confidentiality or authentication. (2) More seriously, the certificate is an unconstrained CA (`Basic Constraints: critical, CA:TRUE`, no key-usage or name constraints), and the example's README suggested adding it to your trust store. Anyone who did that trusts a root CA whose private key is public: anyone can mint a certificate for any site that machine will accept, and intercept its HTTPS traffic |
| Remediation | The pair is removed and withdrawn. The example now generates its own pair per checkout (`examples/nginx/gen-cert.sh`, run by the compose `certgen` service) into the git-ignored `examples/nginx/certs/`. The generated certificate is a leaf (`CA:FALSE`, serverAuth only), so trusting it vouches for nothing but itself |
| History | Git history keeps the old key. Rewriting history would not help: the key has been public since 2025-10-03 and lives in every clone and fork. What protects users is removing the certificate from trust stores, below, so history is not rewritten |
| Assessed | 2026-12-03 |

**If you used the example before this change:**

1. If you ever added its `fullchain.pem` to a trust store (macOS Keychain,
   Windows certificate store, a Linux CA bundle, Firefox's certificate
   manager), remove the certificate with the SHA-256 fingerprint above from
   every one of them. Deleting the files is not enough.
2. Delete the old `fullchain.pem` and `privkey.pem` wherever you copied
   them, and let the example generate a new pair, or use a certificate from
   a real CA.

---

## Shai-hulud 2.0 supply chain risk

As of 2026-01-27, automated checks for Shai-hulud 2.0 indicators of compromise (IoCs) found **no evidence of compromise** in this repository.

The scanner performed the following checks:

- Searched for risky npm lifecycle scripts (preinstall, postinstall)
- Checked for known Shai-hulud 2.0 payload files (setup_bun.js, bun_environment.js)
- Inspected GitHub Actions workflows for discussion-triggered backdoor patterns and secret-dumping jobs
- Searched for known self-hosted runner and Docker breakout markers
- Checked for leaked cloud credentials and unsafe npm token usage
- Compared dependencies against a supplied list of known compromised npm packages (if provided)

No matches were found. This is not a guarantee of safety, but it indicates that this project does not currently exhibit known Shai-hulud 2.0 patterns.

### Hardening against Shai-hulud-style attacks

Regardless of current status, this project aims to reduce supply chain risk through the following practices:

- Dependencies are pinned, with automated checks to avoid adopting very recent releases until they age out an organization-defined delay window.
- CI/CD tokens and cloud credentials follow least-privilege and short-lived patterns.
- GitHub Actions workflows are restricted to known, reviewed actions from trusted sources.
- Secret scanning is enabled for this repository.
- npm lifecycle scripts are avoided where possible and are never used to download and execute remote code.
  The project defines no `preinstall`, `install` or `postinstall` script of its own, and no project
  script runs `npm install` (see [Install-time lifecycle scripts](#install-time-lifecycle-scripts)).
- Cloud IAM policies are configured so that developer or CI credentials cannot directly access production infrastructure.

For more information about detection logic or mitigations, contact the security team via [GitHub Security Advisories](https://github.com/billchurch/WebSSH2/security/advisories).

---

## Install-time lifecycle scripts

As of 2026-10-20, the project no longer ships `scripts/postinstall.js`. That
script ran on every `npm install` (and from `npm run prepare:runtime`, which CI
called after `npm ci --ignore-scripts`) and installed a platform-specific
`@rollup/rollup-*` native binary with `npm install <pkg> --no-save` and no
version. Because the package was resolved outside `package-lock.json`, it
skipped lockfile pinning, `npm ci` integrity checks and the 14-day quarantine
for new releases.

| Aspect | Status |
| --- | --- |
| Why it was safe to remove | Vitest now runs on Vite 8 (Rolldown/Oxc); no package in the lockfile depends on `rollup` or `@rollup/rollup-*` |
| `postinstall` | Removed from `package.json` |
| `prepare:runtime` | Kept as a no-op for downstream pipelines that call it; it installs nothing |
| CI (`.github/workflows/ci.yml`), devcontainer setup | No longer call `prepare:runtime`; installs stay `npm ci --ignore-scripts` plus `npm rebuild better-sqlite3` |
| Docker image | Never ran the script; unchanged apart from a comment |
| Release tarball | No longer includes `scripts/postinstall.js` |
| Regression test | `tests/unit/scripts/lifecycle-scripts.vitest.ts` fails if an install-time lifecycle script or an unpinned `npm install` returns |

Any native binary a future dependency needs must arrive through the lockfile
(for example as a pinned `optionalDependencies` entry gated by `os`/`cpu`),
never from a script that installs packages at install time.

---

## Rollup path traversal vulnerability (GHSA-mw96-cpmx-2vgc)

As of 2026-02-26, we evaluated the following vulnerability affecting our dev dependencies:

### GHSA-mw96-cpmx-2vgc (Rollup Arbitrary File Write)

| Aspect            | Status                                              |
| ----------------- | --------------------------------------------------- |
| Affected versions | rollup 4.0.0 - 4.58.0                              |
| Severity          | HIGH                                                |
| Our version       | rollup@4.59.0 (updated from 4.57.1)                |
| Status            | **Patched** - updated to fixed version              |

This vulnerability allows arbitrary file writes via path traversal in rollup's bundle output.

**Action taken:**

- Updated rollup from 4.57.1 to 4.59.0 which includes the fix
- rollup is a dev dependency only (used by Vitest) and does not ship in production builds
- Exception to the 2-week age-out policy was granted due to high severity

---

## TeamPCP / CanisterWorm supply chain attack (Trivy compromise)

As of 2026-03-24, we evaluated the TeamPCP campaign that compromised
Aqua Security's GitHub and Docker Hub accounts, injecting malware
into the Trivy vulnerability scanner and propagating a
self-replicating worm ("CanisterWorm") through npm packages.

### Exposure assessment

This repository uses `aquasecurity/trivy-action` in CI (`ci.yml`):

| Aspect | Status |
| --- | --- |
| Trivy action pinning | Pinned to commit SHA `76071ef0...` (v0.31.0) |
| Compromised packages in deps | **None found** |
| Filesystem IOCs | **None found** |
| npm publishing | **Not applicable** — webssh2 is not published to npm |
| Status | **Not compromised** |

### Why we are not affected

- GitHub Actions are **pinned to commit SHAs**, not mutable tags,
  preventing silent tag-based substitution
- The pinned SHA `76071ef0d7ec797419534a183b498b4d6366cf37` predates
  the compromise and was verified against the pre-incident
  repository state
- This repository does not publish to npm and has no npm tokens
  configured, so there is nothing for the worm to exfiltrate or
  abuse
- No known compromised dependencies were found in
  `package-lock.json`

### Remediation actions taken

1. **Trivy action review**: Confirmed pinned SHAs correspond to
   legitimate pre-compromise commits
2. **IOC scan**: Checked build systems for CanisterWorm filesystem
   artifacts — none found
3. **Dependency audit**: Scanned all `package-lock.json` files
   against known compromised package list — clean

### CanisterWorm indicators of compromise (IOCs)

For reference, the following IOCs were published by Aikido and
Socket:

**C2 infrastructure:**

- ICP canister: `tdtqy-oyaaa-aaaae-af2dq-cai.raw.icp0.io`
- Cloudflare tunnels:
  `souls-entire-defined-routes.trycloudflare.com`,
  `investigation-launches-hearings-copying.trycloudflare.com`,
  `championships-peoples-point-cassette.trycloudflare.com`

**Filesystem artifacts:**

- `~/.local/share/pgmon/service.py`,
  `~/.config/systemd/user/pgmon.service`
- `/var/lib/svc_internal/runner.py`, `/var/lib/pgmon/pgmon.py`
- `/tmp/pglog`, `/tmp/.pg_state`

**Kubernetes artifacts (kube-system namespace):**

- DaemonSets: `host-provisioner-iran`, `host-provisioner-std`
- Container names: `kamikaze` (wiper), `provisioner` (backdoor)

**Compromised npm packages (partial list):**

- 28 packages in `@EmilGroup` scope, 16 in `@opengov` scope
- `@teale.io/eslint-config` (v1.8.11, v1.8.12),
  `@airtm/uuid-base32`, `@pypestream/floating-ui-dom`

### References

- [Ars Technica — Self-propagating malware poisons open source software](https://arstechnica.com/security/2026/03/self-propagating-malware-poisons-open-source-software-and-wipes-iran-based-machines/)
- [Aikido — TeamPCP Deploys CanisterWorm on NPM Following Trivy Compromise](https://www.aikido.dev/blog/teampcp-deploys-worm-npm-trivy-compromise)
- [Aikido — CanisterWorm Gets Teeth: TeamPCP's Kubernetes Wiper Targets Iran](https://www.aikido.dev/blog/teampcp-stage-payload-canisterworm-iran)

## Axios npm supply chain attack (March 2026)

As of 2026-03-31, we evaluated the axios npm supply chain attack in which
a compromised maintainer account was used to publish malicious versions
containing a cross-platform RAT delivered via a hidden `plain-crypto-js`
dependency.

### Exposure assessment

| Aspect | Status |
| --- | --- |
| Compromised versions | `axios@1.14.1`, `axios@0.30.4` |
| axios in dependencies | **Not present** — webssh2 does not use axios |
| `plain-crypto-js` in deps | **Not found** |
| Other compromised packages | **Not found** (`@qqbrowser/openclaw-qbot`, `@shadanai/openclaw`) |
| Filesystem IOCs | **None found** |
| Status | **Not compromised** |

### Why we are not affected

- webssh2 **does not depend on axios** at all — neither directly nor
  transitively
- The malicious dependency `plain-crypto-js@4.2.1` is not present in
  `package-lock.json`
- No filesystem IOCs were found on build systems
- This repository does not publish to npm and has no npm tokens configured

### Indicators of compromise (IOCs)

For reference, the following IOCs were published by Snyk:

**C2 infrastructure:**

- Domain: `sfrclak[.]com:8000` (IP: `142.11.206.73`)

**Filesystem artifacts:**

- macOS: `/Library/Caches/com.apple.act.mond`
- Windows: `%PROGRAMDATA%\wt.exe`
- Linux: `/tmp/ld.py`

**Compromised npm packages:**

- `axios@1.14.1`, `axios@0.30.4`
- `plain-crypto-js@4.2.1` (hidden malicious dependency)
- `@qqbrowser/openclaw-qbot@0.0.130`
- `@shadanai/openclaw` (versions `2026.3.31-1`, `2026.3.31-2`)

### References

- [Snyk — Axios npm package compromised in supply chain attack](https://snyk.io/blog/axios-npm-package-compromised-supply-chain-attack-delivers-cross-platform/)

---

## esbuild RCE via Deno module (GHSA-gv7w-rqvm-qjhr)

As of 2026-07-30, we completed mitigation of GHSA-gv7w-rqvm-qjhr, a remote
code execution flaw in esbuild's Deno module (`lib/deno/mod.ts`) that downloads
native binaries and writes them to disk with executable permissions without
integrity verification when `NPM_CONFIG_REGISTRY` is attacker-controlled.

### Exposure assessment

| Aspect | Status |
| --- | --- |
| Affected versions | esbuild 0.17.0 - < 0.28.1 |
| Severity | HIGH (CVSS 8.1) |
| Mitigation | **Retired** — vulnerable range no longer resolved; remaining esbuild is tsx's dev-only copy at 0.28.1 (patched) via natural resolution |
| Dependency path | dev-only: `tsx` → `esbuild@0.28.1` (patched); `vitest` → `vite@8.3.3` (Rolldown/Oxc, no esbuild). Vite 8 lists esbuild only as an optional peer, satisfied by tsx's copy — it does not pull esbuild itself |
| Resolution | Vite 8 migration removes esbuild from the vite/vitest chain; tsx retains the patched 0.28.1 |

### Mitigation history

**2026-06-16**: Initial assessment — esbuild@0.28.1 pinned via `overrides`

- The vulnerable code is in esbuild's **Deno** module; webssh2 runs under
  **Node.js** only (no Deno usage), so the code path was never reachable.
- However, for defense-in-depth, added `overrides.esbuild: "^0.28.1"` (pinned
  to fixed release) and bumped Vite 7.3.2 → 7.3.5, Vitest 4.1.4 → 4.1.9.
- esbuild 0.28.1 (published 2026-06-11) applied the quarantine exception for
  HIGH-severity advisories.
- Related advisory GHSA-g7r4-m6w7-qqqr (dev-server) also resolved.

**2026-07-30**: Cleanup complete — Vite 8 migration (issue [#550](https://github.com/billchurch/webssh2/issues/550))

- Upgraded Vitest to Vite 8.1.4 (Rolldown/Oxc backend), eliminating the vulnerable
  esbuild chain: Vitest → Vite 8.1.4 no longer requires esbuild.
- Retired `overrides.esbuild: "^0.28.1"` mitigation entirely — no longer needed.
- esbuild still present as dev-only: `tsx@4.23.1` (TypeScript runner, esbuild-based
  by design) requires `esbuild ~0.28.0`, which resolves to **0.28.1 (the fixed version)** by natural resolution.
- webssh2_client upgraded to v5.4.0 (billchurch/webssh2_client#132), clearing
  esbuild from the client build entirely.
- Vite 8.1.4 override remains temporarily for supply-chain quarantine
  (8.1.5 published within 14-day window). Will be dropped once a ≥14-day-old
  Vite 8.x release becomes available.
- `npm audit --audit-level=high` reports 0 vulnerabilities.

**2026-10-20**: Quarantine pins retired (issue [#585](https://github.com/billchurch/webssh2/issues/585))

- Removed the temporary `overrides` pins `vite: 8.1.4` and `lightningcss: 1.32.0`.
  Both now resolve from `vitest`'s own range. The lockfile was regenerated with
  `npm install --before=2026-10-06T22:00:00Z`, so every changed version is at
  least 14 days old.
- Resolved versions (dev-only, via `vitest@4.1.11`): `vite@8.3.3` (published
  2026-10-06), `lightningcss@1.33.0` (published 2026-07-20), `rolldown@1.2.12`
  (published 2026-09-30). `vite@8.3.3` was published by the same GitHub Actions
  trusted publisher as earlier releases.
- The exact pin had started to block a patch: `vite@8.1.4` falls in the
  vulnerable range of GHSA-698v-4r3x-3vcv, GHSA-r825-w8mm-5pxw and
  GHSA-587h-7wmj-h5pm (HIGH, bundled `launch-editor`, Windows dev server only;
  fixed in 8.1.6 / 8.2.4 / 8.3.3). Not reachable from the production install
  or the Docker image, and webssh2 does not run the Vite dev server.
- `npm audit --audit-level=high` reports 0 vulnerabilities.

---

**Last updated:** 2026-10-20

**Next review:** 2026-10-30
