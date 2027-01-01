# Breaking Changes in Configuration Format

This document outlines the breaking changes and updates to the configuration format between versions. These changes require manual updates to your existing `config.json` files.

## Major Structure Changes

### Removed Sections

The following sections have been completely removed:

- `socketio` - Socket.IO configuration is now handled internally
- `terminal` - Terminal configuration moved to client-side
- `serverlog` - Logging configuration simplified
- `algorithms` - Moved under the `ssh` section
- `accesslog` - Removed
- `verify` - Removed
- `safeShutdownDuration` - Removed

### Renamed and Restructured Sections

#### HTTP Configuration

- Old: `socketio.origins`
- New: `http.origins`

```diff
- "socketio": {
-   "serveClient": false,
-   "path": "/ssh/socket.io",
-   "origins": ["localhost:2222"]
- }
+ "http": {
+   "origins": ["*.*"]
+ }
```

#### SSH Algorithms

- Old: Root-level `algorithms` object
- New: Moved to `ssh.algorithms`

```diff
- "algorithms": {
+ "ssh": {
+   "algorithms": {
      "kex": [...],
      "cipher": [...],
      "hmac": [...],
      "compress": [...]
+     "serverHostKey": [...]
    }
+ }
```

#### Session Configuration

```diff
  "session": {
-   "name": "WebSSH2",
+   "name": "webssh2",
    "secret": "secret"
  }
```

### New Options

#### SSH Configuration

Added under the `ssh` section:

```json
{
  "ssh": {
    "alwaysSendKeyboardInteractivePrompts": false,
    "disableInteractiveAuth": false
  }
}
```

#### Feature Options

Renamed and expanded options:

```diff
  "options": {
    "challengeButton": true,
-   "allowreauth": false
+   "autoLog": false,
+   "allowReauth": true,
+   "allowReconnect": true,
+   "allowReplay": true
  }
```

## Detailed Changes

### 1. Authentication Options

- Added support for SSH private key authentication via `user.privateKey` and passphrase encrypted private keys via `user.passphrase`
- Since 6.0.0, server-configured credentials (`user.name` plus `user.password` or `user.privateKey`) are only used for the configured `ssh.host` and `ssh.port`. A request that names another host or port in the URL, query string or POST body gets `403 Forbidden` instead of connecting with those credentials. If `ssh.host` is not set, the configured credentials are never used. Credentials that the visitor supplies are not affected. See [Server-configured credentials only reach `ssh.host`](../../SECURITY.md#server-configured-credentials-only-reach-sshhost).
- With `sso.enabled`, a POST to `/ssh` that leaves out credentials gets them from `user.name` and `user.password`. The configured password is filled in only when the POST sends no username, or exactly `user.name` (surrounding spaces are ignored; case matters, as on SSH servers), and no password. A POST that sends a password but no username gets `user.name` and stays limited to `ssh.host`. A POST that names another user is treated as the visitor's own credentials and needs both fields.
- Removed `user.overridebasic` option
- Added keyboard-interactive authentication controls

### 2. Server Settings

- Default port changed from 2224 to 2222
- Socket.IO path is now fixed at "/ssh/socket.io"
- Added server host key algorithm configurations

### 2a. Security Headers (New Default)

- The server now applies a secure set of HTTP response headers by default via `app/security-headers.ts`.
- A Content Security Policy (CSP) is included and tightened for xterm.js. `script-src` no longer allows `'unsafe-inline'` (removed in Phase 2 via JSON config-block injection); `style-src` retains `'unsafe-inline'` for xterm.js inline styles.
- These headers are applied before session middleware in `app/middleware/index.ts`.

Notes:

- The CSP mode and key directives are controlled via the `csp` config block and `WEBSSH2_CSP_*` environment variables — see [Security Headers & CSP](#security-headers--csp-reference).
- HSTS (`Strict-Transport-Security`) is set only when the request is HTTPS (`req.secure`). Behind a TLS-terminating proxy, set [`http.trustProxy`](#running-behind-a-reverse-proxy-httptrustproxy) so forwarded HTTPS requests count.

### 3. Terminal Configuration

All terminal-specific configurations have been removed from server config:

```diff
- "terminal": {
-   "cursorBlink": true,
-   "scrollback": 10000,
-   "tabStopWidth": 8,
-   "bellStyle": "sound",
-   "fontSize": 14
- }
```

These settings are now managed client-side.

## Migration Guide

1. Create a new `config.json` file based on the new format
2. Move your existing settings to their new locations
3. Remove any deprecated options
4. Add new required options
5. Test your configuration before deploying to production

## Default Configuration Example

```json
{
  "listen": {
    "ip": "0.0.0.0",
    "port": 2222
  },
  "http": {
    "origins": ["*.*"]
  },
  "user": {
    "name": null,
    "password": null,
    "privateKey": null,
    "passphrase": null
  },
  "ssh": {
    "host": null,
    "port": 22,
    "term": "xterm-256color",
    "readyTimeout": 20000,
    "keepaliveInterval": 120000,
    "keepaliveCountMax": 10,
    "algorithms": {
      "cipher": [
        "aes128-ctr",
        "aes192-ctr",
        "aes256-ctr",
        "aes128-gcm",
        "aes128-gcm@openssh.com",
        "aes256-gcm",
        "aes256-gcm@openssh.com",
        "aes256-cbc"
      ],
      "compress": [
        "none",
        "zlib@openssh.com",
        "zlib"
      ],
      "hmac": [
        "hmac-sha2-256",
        "hmac-sha2-512",
        "hmac-sha1"
      ],
      "kex": [
        "ecdh-sha2-nistp256",
        "ecdh-sha2-nistp384",
        "ecdh-sha2-nistp521",
        "diffie-hellman-group-exchange-sha256",
        "diffie-hellman-group14-sha1"
      ],
      "serverHostKey": [
        "ecdsa-sha2-nistp256",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp521",
        "ssh-rsa"
      ]
    },
    "envAllowlist": ["ONLY_THIS", "AND_THAT"],
    "maxExecOutputBytes": 10485760,
    "outputRateLimitBytesPerSec": 0,
    "socketHighWaterMark": 16384,
    "maxQueuedInputBytes": 4194304,
    "maxConcurrentExecs": 4,
    "maxTotalExecOutputBytes": 134217728,
    "maxTotalQueuedInputBytes": 67108864,
    "maxTotalQueuedOutputBytes": 134217728,
    "memoryHighWaterPercent": 70,
    "memoryLowWaterPercent": 55,
    "maxSocketsPerClient": 32,
    "maxTotalSockets": 2000,
    "maxPreLoginMessageBytes": 131072,
    "maxPreLoginSockets": 0,
    "maxSessions": 0,
    "sessionReserveBytes": 4194304,
    "maxSessionsPerClient": 0,
    "hostKeyVerification": {
      "enabled": false,
      "mode": "hybrid",
      "unknownKeyAction": "prompt",
      "serverStore": {
        "enabled": true,
        "dbPath": "/data/hostkeys.db"
      },
      "clientStore": {
        "enabled": true
      }
    }
  },
  "options": {
    "challengeButton": true,
    "autoLog": false,
    "allowReauth": true,
    "allowReconnect": true,
    "allowReplay": false
  }
}
```

## Security Headers & CSP (Reference)

The security-headers middleware applies a set of standard headers on every response. Header names and common defaults are centralized in `app/constants.ts` (`HEADERS`, `DEFAULTS`).

- `X-Content-Type-Options`: `nosniff`
- `X-XSS-Protection`: `1; mode=block`
- `Referrer-Policy`: `strict-origin-when-cross-origin`
- `Permissions-Policy`: disables geolocation, microphone, camera
- `Strict-Transport-Security`: 1 year (HTTPS requests only, see [`http.trustProxy`](#running-behind-a-reverse-proxy-httptrustproxy)); max-age is `DEFAULTS.HSTS_MAX_AGE_SECONDS`.
- `X-Frame-Options`: derived from `csp.frameAncestors` — see below.
- `Content-Security-Policy` / `Content-Security-Policy-Report-Only`: controlled by the `csp` config block — see below.

### Running behind a reverse proxy (`http.trustProxy`)

`http.trustProxy` tells the server which peers may set `X-Forwarded-For`,
`X-Forwarded-Proto` and `X-Forwarded-Host`. It is unset by default, and then
these headers are ignored and nothing changes for direct deployments.

```json
{
  "http": {
    "origins": ["https://webssh.example.com"],
    "trustProxy": ["10.0.0.5"]
  }
}
```

Accepted values (passed to Express's `trust proxy` setting):

| Value | Meaning |
| --- | --- |
| unset, `false`, `0` or `[]` (default) | Trust no proxy |
| list of strings | Trust only peers that match: IPv4/IPv6 addresses, CIDR ranges (`10.0.0.0/8`, `fd00::/8`; prefix 1-32 for IPv4, 1-128 for IPv6), or `loopback`, `linklocal`, `uniquelocal` |
| positive integer | Trust that many hops in front of the server |
| `true` | Trust every peer |

A `/0` range such as `0.0.0.0/0` is rejected because Express does not accept it;
use `true` to trust every peer. Anything else that is not listed (for example a
hostname, a netmask, or a string such as `"yes"`)
fails config validation at startup with an error that names `http.trustProxy`.

When a request comes from a trusted peer with `X-Forwarded-Proto: https`:

- `Strict-Transport-Security` is sent.
- The strict CSP `connect-src` variant (only `https://` and `wss://` origins) is used.
- The session cookie is marked `Secure` (the cookie uses `secure: 'auto'` whenever `trustProxy` is set).
- The socket URL injected into the client page uses `https://`.
- `req.ip` is the client address from `X-Forwarded-For`, so per-IP limits and logs see the real client.

`sso.trustedProxies` keeps matching the address of the connecting peer, not `X-Forwarded-For`.

**Warning:** do not use `true` or a hop count if clients can reach the gateway
without going through the proxy. They could then forge these headers. Prefer the
proxy's own addresses. See SECURITY.md, "Running behind a reverse proxy".

### Content Security Policy (CSP)

The CSP is config-toggled and tightened. The `csp` block in `config.json` controls the mode, reporting endpoint, and the two operator-adjustable directive values:

```json
"csp": {
  "mode": "report-only",
  "reportUri": "/ssh/csp-report",
  "connectSrc": [],
  "frameAncestors": ["none"]
}
```

#### `csp.mode`

| Value | Behaviour |
| --- | --- |
| `off` | No CSP header is sent |
| `report-only` | `Content-Security-Policy-Report-Only` header — browsers report violations but are **not** blocked. A `security_posture` warn is logged at startup |
| `enforce` | `Content-Security-Policy` header — browsers block policy violations. A `security_posture` warn is logged when combined with wildcard `http.origins` |

`report-only` is the default. It is the recommended starting posture: deploy, collect `csp_violation` events, verify the policy is clean, then switch to `enforce`.

#### Tightened directive set

The policy shipped in Phase 2 removes `'unsafe-inline'` from `script-src` (made possible by the JSON config-block injection, which eliminated the legacy inline script):

- `script-src 'self'` — no inline scripts permitted
- `style-src 'self' 'unsafe-inline'` — inline styles required by xterm.js
- `object-src 'none'`
- `base-uri 'none'`
- `connect-src` — derived (see below)
- `frame-ancestors` — derived from `csp.frameAncestors` (see below)
- `report-uri` + `Reporting-Endpoints` / `report-to` — the value of `csp.reportUri`

#### `csp.connectSrc` and `connect-src` derivation

`connect-src` is built from three sources, merged at startup:

1. `'self'` (always included)
2. Entries from `http.origins` that are **not** wildcards — concrete origins such as `https://gw.example:8443` are safe CSP sources and are added automatically
3. Entries from `csp.connectSrc` — the operator allowlist

**Wildcard caveat**: The default `http.origins` value is `["*:*"]`. Wildcard patterns are not valid CSP source expressions and are silently dropped. With the default wildcard CORS setting, `connect-src` is therefore just `'self'`. For split client/gateway deployments where the browser connects to a different origin than the page origin, either add explicit socket gateway URLs to `csp.connectSrc` or replace `http.origins` with a concrete allowlist.

```json
{
  "http": { "origins": ["https://gw.example:8443"] },
  "csp": {
    "mode": "enforce",
    "connectSrc": ["wss://gw.example:8443"]
  }
}
```

#### `csp.frameAncestors` and `X-Frame-Options`

`csp.frameAncestors` is an array of origins that may embed WebSSH2 in an `<iframe>`. It drives both the CSP `frame-ancestors` directive and the legacy `X-Frame-Options` header:

| `frameAncestors` value | `frame-ancestors` directive | `X-Frame-Options` |
| --- | --- | --- |
| `["none"]` (default) | `frame-ancestors 'none'` | `DENY` |
| `["self"]` | `frame-ancestors 'self'` | `SAMEORIGIN` |
| explicit origin list | `frame-ancestors <origins>` | omitted (CSP alone) |

#### CSP violation reporting

`POST /ssh/csp-report` is an unauthenticated endpoint that receives browser violation reports. Key properties:

- Per-IP rate-limited (default 60 reports/min) and body-capped at 8 KB
- Logs a structured `csp_violation` event (see [logging.md](../logging.md))
- Always returns `204 No Content`
- The CSP header advertises the endpoint via `report-uri` and `report-to` / `Reporting-Endpoints`
- Operators should also apply an upstream/reverse-proxy rate limit on `POST /ssh/csp-report`

#### No violations on a normal page load

The server injects runtime config only through the inert JSON config block, and the bundled client contains no executable inline script, so a normal page load produces no `csp_violation` reports. Every report is logged at `warn` level. The legacy `window.webssh2Config` inline script was removed in 6.0.0; a custom client build must read the JSON config block (client 5.1.0 or newer).

### Socket.IO Origins (`http.origins`)

`http.origins` lists the other sites whose pages may open the Socket.IO
connection (`/ssh/socket.io`, and `/telnet/socket.io` when telnet is on).
It sets the CORS headers for the polling transport and is part of the
check that every Socket.IO handshake, polling or WebSocket, goes through.

| Option | Type | Default | Env var |
| --- | --- | --- | --- |
| `http.origins` | `string[]` | `["*:*"]` | `WEBSSH2_HTTP_ORIGINS` |

When the gateway serves the client page, it puts a handshake token in the
page's config block, and the bundled client sends it back when it opens the
socket. The token is random and signed with `session.secret`. If the
visitor's session holds data (credentials from a login, options), the token
is also stored in the session; an anonymous page view stores nothing and
still creates no session. A handshake is accepted when:

- it carries no `Origin` and no `Sec-Fetch-*` header (scripts and other
  non-browser clients, as before);
- its `Origin` is listed in `http.origins`; or
- it presents a token: exactly its session's token when its session holds
  data, or any token this gateway signed in the last
  `session.sessionTimeout` when its session is empty.

A page that has not loaded the gateway's own page cannot know the token,
even when the browser sends it the session cookie. After a new login in
another tab, or once the session expires, an open page needs a reload
before it can open a new socket.

Anything else is refused and logs a `socket_origin_rejected` warning that
names the origin and the reason (never the token or the cookie).
`Origin: null`, a malformed `Origin`, and a browser request without
`Origin` that is not same-origin are refused even when listed or with a
token.

The check does not depend on the `Host` or `X-Forwarded-*` headers, so
nothing needs configuring for it behind a reverse proxy.

> [!WARNING]
> Give the gateway a host name of its own. Browsers don't scope cookies by
> port, so any other web server on the same host name (another port) is sent
> the gateway's session cookie, and can use it to load the gateway page and
> its token. The same applies to anything that can set cookies for the
> gateway's host name. Run other services on other host names.

Entries use the same format and matching as
[`http.allowedPostOrigins`](#credential-post-origin-allowlist-httpallowedpostorigins)
(`https://portal.example.com:8443`). A legacy `host[:port]` entry
(`portal.example.com:8443`) matches that host over `http` and `https`.
Wildcard entries such as the default `*:*` match nothing.

**Upgrade note (releases after 6.3.0).** A page that opens the socket
without being served by the gateway, such as a portal with its own copy of
the client or a custom client, has no token. List that page's origin in
`http.origins`:

```json
{
  "http": {
    "origins": ["https://portal.example.com"]
  }
}
```

The bundled client served by the gateway needs no change, including when
it is shown in an `<iframe>` on another site (`csp.frameAncestors`).

### Credential POST Origin Allowlist (`http.allowedPostOrigins`)

`http.allowedPostOrigins` lists the sites that may POST credentials to
`POST /ssh`, `POST /ssh/host/:host`, `POST /telnet` and
`POST /telnet/host/:host` from another origin. It protects those routes
against cross-site request forgery. It is separate from `http.origins`,
which controls the Socket.IO origin check.

| Option | Type | Default | Env var |
| --- | --- | --- | --- |
| `http.allowedPostOrigins` | `string[]` | unset | `WEBSSH2_HTTP_ALLOWED_POST_ORIGINS` |

```json
{
  "http": {
    "origins": ["*:*"],
    "allowedPostOrigins": ["https://portal.example.com", "https://intranet.example.com:8443"]
  }
}
```

**Entry format.** Each entry is a bare origin, `scheme://host[:port]`,
with an `http` or `https` scheme. Matching is exact but ignores case and
the scheme's default port (`:443` / `:80`): `HTTPS://Portal.Example.com:443`
matches `https://portal.example.com`. One trailing `/` is accepted and
removed. Enter internationalized host names in `xn--` (punycode) form.

**Validation errors.** The server refuses to start, and names the bad
entry, when an entry:

- has a path, query string, fragment or user info
  (`https://portal.example.com/login`)
- uses a wildcard (`https://*.example.com`, `*`)
- is `null`
- uses another scheme (`ftp://x`) or is not a URL (`portal.example.com`)

For example:

```text
Configuration validation failed: http.allowedPostOrigins.0: allowedPostOrigins entry "https://portal.example.com/login" is invalid: must be a bare origin scheme://host[:port] with no path, query, fragment or credentials
```

**When the check runs.** When `allowedPostOrigins` is not empty, or when
`sso.enabled` and `sso.csrfProtection` are both `true`. Otherwise the
routes accept every POST, as before. With SSO enabled, requests from
`sso.trustedProxies` IPs or with the SSO username or session header skip
the check. The `trustedProxies` exemption goes by the TCP peer's address
only, so a reverse proxy that relays browser requests and is listed there
turns the check off for all relayed traffic, cross-site POSTs included. List
only proxies that make their own POSTs (see
[SSO](../features/SSO.md#csrf-protection-for-credential-posts)).

**Decision table.** Evaluated in this order; the first match wins.

| # | Request | Result |
| --- | --- | --- |
| 1 | `Sec-Fetch-Site: same-origin` | Accept |
| 2a | `Origin: null` | Reject |
| 2b | `Origin` listed in `allowedPostOrigins` | Accept |
| 2c | `Origin` present, not listed | Reject |
| 3 | Neither `Origin` nor `Sec-Fetch-Site` present | Accept (debug log) |
| 4 | Anything else (for example `Sec-Fetch-Site: same-site`, `cross-site` or `none` without a listed `Origin`) | Reject |

A rejected POST gets `403 {"error":"Forbidden"}` and a `policy_block`
log event. See [SECURITY.md](../../SECURITY.md#credential-post-csrf-protection)
for the per-header table, worked examples and the default risk, and
[ADR 0001](../adr/0001-origin-allowlist-for-credential-posts.md) for the
design reasons.

### Centralized Constants

Common defaults live in `app/constants.ts`:

- `DEFAULTS`: server defaults (e.g., `SSH_READY_TIMEOUT_MS`, `IO_PING_INTERVAL_MS`, `SESSION_COOKIE_NAME`, `HSTS_MAX_AGE_SECONDS`).
- `ENV_LIMITS`: caps for environment variables forwarded to SSH.
- `HEADERS`: canonical HTTP header names used by the server.

### Credential Replay (`options.allowReplay`)

> [!IMPORTANT]
> **Upgrading: credential replay is now off by default.** Releases after 6.3.0
> set `options.allowReplay` to `false` (it was `true`). If your users rely on
> the **Credentials** menu item, for example SSO or PUA setups such as BIG-IP
> APM WebSSO that post an ephemeral per-user password and replay it for
> `sudo` or step-up prompts, turn it back on with
> `"options": { "allowReplay": true }` or `WEBSSH2_OPTIONS_ALLOW_REPLAY=true`.
> Replay still never sends the server-configured `user.password`. See
> [ADR 0002](../adr/0002-new-features-are-opt-in.md), exception (d).

- `options.allowReplay` (boolean, default `false`): when `true`, the client
  menu offers **Credentials**. Choosing it makes the server type the
  session's stored SSH password, followed by a line ending, into the
  terminal, as if the user had typed it (for prompts such as `sudo`). The
  password lands in whatever is reading the terminal at that moment, so
  enable replay only where users may see their own password in clear text.
  Environment variable: `WEBSSH2_OPTIONS_ALLOW_REPLAY`.
- Replay only sends a password the user supplied for the current connection:
  through the login form, a credential `POST` they sent, or HTTP Basic Auth
  they typed. It never replays server-configured credentials (`user.name`
  with `user.password`), including the password the SSO middleware fills in
  for a `POST` that carries no credentials: the client never had that
  password, so the server refuses the request and logs a
  `credential_replay_refused` warning. A login with no password (a private
  key) has nothing to replay, and a password is never carried over to a
  later login on the same page. In each of these cases the `permissions`
  event reports `allowReplay: false`, so the client hides the menu item.

#### Example: SSO / PUA with ephemeral credentials

An SSO gateway (for example BIG-IP APM WebSSO) posts each user's own,
short-lived password to `POST /ssh/host/:host`. That password came from the
user's request, so replay may send it, for `sudo` or step-up prompts:

```json
{
  "ssh": { "host": "ssh.example.com", "port": 22 },
  "sso": { "enabled": true, "csrfProtection": true, "trustedProxies": ["10.0.0.5"] },
  "options": { "allowReplay": true }
}
```

Or with environment variables:

```bash
WEBSSH2_SSH_HOST=ssh.example.com
WEBSSH2_SSO_ENABLED=true
WEBSSH2_SSO_CSRF_PROTECTION=true
WEBSSH2_SSO_TRUSTED_PROXIES=10.0.0.5
WEBSSH2_OPTIONS_ALLOW_REPLAY=true
```

Leave `user.password` unset here. If a `POST` carries no credentials and the
SSO middleware fills in `user.name` and `user.password` instead, replay is
refused for that session.

#### Credential Replay Line Ending

You can choose whether credential replay sends a carriage return (CR) or carriage return + line feed (CRLF).

- `options.replayCRLF` (boolean, default `false`): When `true`, the server will send CRLF when replaying credentials (useful for some sudo/tty configurations). When `false` (default), it sends LF (`\n`) only.

This option can also be controlled via the environment variable `WEBSSH2_OPTIONS_REPLAY_CRLF`.

### WebSocket Transport Configuration (`options.transport`)

Control which Socket.IO transports are available to the client for connecting to the server.

- `options.transport` (string or array, default: unset — the client's own transport order applies): Specifies the order of transport protocols. Can be a string (`"websocket"` or `"polling"`) or an array (`["websocket", "polling"]`). Order is significant — the first available transport is preferred. Unrecognized values are ignored; if no valid values remain, a warning is logged and the setting is left unset.

- Env var: `WEBSSH2_OPTIONS_TRANSPORT` (comma-separated string, e.g., `websocket,polling`)

#### Use Cases

**WebSocket-blocking proxies (polling-first):**

```json
{
  "options": {
    "transport": ["polling", "websocket"]
  }
}
```

When WebSocket is blocked by a proxy or load balancer, polling-first ensures a working connection before attempting WebSocket upgrade.

**Polling only (restrictive networks):**

```json
{
  "options": {
    "transport": "polling"
  }
}
```

> **SFTP downloads and polling:** SFTP paces downloads by the output queued for the browser, measured the same way as for the terminal on every transport: the WebSocket's buffered bytes, or over `polling` the output the browser has not fetched yet. A client that stops polling stops the download ([ADR 0008](../adr/0008-sftp-binary-frames-with-backpressure.md)).

**WebSocket only (low-latency environments):**

```json
{
  "options": {
    "transport": "websocket"
  }
}
```

#### Client Requirement

The bundled client supports this option. The setting is delivered to the client via the JSON config block (`<script type="application/json" id="webssh2-config">`) as `socket.transports`. A custom client built from the former `webssh2_client` package needs 5.3.0 or newer; earlier versions ignore this setting.

#### Environment Variables

Set via: `WEBSSH2_OPTIONS_TRANSPORT`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details.

### Terminal Options

- `options.terminal.shiftEnterNewline` (boolean, default `false`): When
  `true`, the client remaps Shift+Enter to send `ESC`+`CR` (`\x1b\r`)
  instead of `CR`, letting TUIs like Claude Code distinguish "insert
  newline" from "submit"
  ([#497](https://github.com/billchurch/webssh2/issues/497)). Users can
  override this per browser in the client's Terminal Settings. Interim
  shim until xterm.js ships Kitty keyboard protocol support in a stable
  release. A non-boolean value logs a `terminal_config_invalid`
  warning and falls back to `false`; startup continues
  ([#649](https://github.com/billchurch/webssh2/issues/649)).

### Connection Info (`options.connectionInfo`)

- `options.connectionInfo` (boolean, default `false`): When `true`, the
  status bar of an SSH session shows how its key exchange is classed, and
  clicking the tag lists the negotiated key exchange, host key and cipher
  ([#679](https://github.com/billchurch/webssh2/issues/679)). The tag is:

  | Tag | When |
  | --- | --- |
  | post-quantum | The key exchange is an ML-KEM method (`mlkem768x25519-sha256` and the like) |
  | CNSA 1.0 | Every negotiated algorithm is in the `cnsa1` preset |
  | classical | Anything else |

  The server sends the values once, after login, in a `connection-info`
  socket event, and adds `connectionInfo: true` to the client config. While
  the option is off it sends neither. Telnet sessions never show it. A
  non-boolean value logs a `connection_info_config_invalid` warning and
  falls back to `false`; startup continues.

```json
{
  "options": {
    "connectionInfo": true
  }
}
```

Set via: `WEBSSH2_OPTIONS_CONNECTION_INFO`

### SSH Environment Variable Allowlist

Control which environment variable names are forwarded to the SSH session. The allowlist is enforced on every source of environment variables (URL `?env=`, POST body) before the shell opens.

- Unset (the default): every name that passes the format/value checks is forwarded.
- Empty list (`[]`): no environment variables are forwarded.
- `ssh.envAllowlist` (array of strings): Only names in this list are forwarded, e.g. `['VIM_FILE','CUSTOM_ENV']`. Other names are dropped silently; the `webssh2:ssh-config` debug log records the dropped names (never their values).
- Env var: `WEBSSH2_SSH_ENV_ALLOWLIST` can be provided as comma-separated or JSON array.

Notes:

- Keys must still match `^[A-Z][A-Z0-9_]*$` and values must not contain `; & | \` $` characters.
- A safety cap limits forwarding to the first 50 pairs.

### SSH Algorithm Presets (`ssh.algorithms.preset`)

`ssh.algorithms.preset` names a predefined set of SSH algorithms, the same
presets as `WEBSSH2_SSH_ALGORITHMS_PRESET`: `modern`, `legacy`, `strict`,
`cnsa1` and `strongest-first`. It is unset by default, and with no preset
the [default lists](#default-algorithm-lists) apply; an empty string counts
as unset.

```json
{
  "ssh": {
    "algorithms": {
      "preset": "cnsa1"
    }
  }
}
```

- **`cnsa1`** allows CNSA 1.0 algorithms only (NSA advisory PP-26-4956,
  Appendix Table II): `ecdh-sha2-nistp384`, `diffie-hellman-group16-sha512`
  and `diffie-hellman-group18-sha512` key exchange; `aes256-gcm@openssh.com`
  and `aes256-ctr`; `hmac-sha2-512-etm@openssh.com` and `hmac-sha2-512`;
  `ecdsa-sha2-nistp384` and `rsa-sha2-512` host keys; no compression. A
  server without any of these in a category fails to connect, by design.
- **`strongest-first`** is the default with the host key list ordered
  strongest first too (P-384 ECDSA and `rsa-sha2-512` first, `ssh-rsa`
  last). A server with several host keys may then present a different key
  than under the default, which host key verification treats as unknown.
- **`strict`** is P-256 only, so it isn't strict in CNSA terms; use `cnsa1`.

**Precedence.** The preset supplies all five lists (`cipher`, `kex`, `hmac`,
`compress`, `serverHostKey`); a list set beside it overrides that one
category:

```json
{
  "ssh": {
    "algorithms": {
      "preset": "cnsa1",
      "serverHostKey": ["ecdsa-sha2-nistp384"]
    }
  }
}
```

Environment variables override `config.json` as usual:
`WEBSSH2_SSH_ALGORITHMS_PRESET` replaces all five lists, and a per-category
variable such as `WEBSSH2_SSH_ALGORITHMS_KEX` replaces its one category. See
[ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md#ssh-algorithms).

An unknown preset name (or a value that isn't a string) logs an
`algorithm_preset_config_invalid` warning and is ignored: any lists set
beside it still apply, and the rest fall back to the defaults. Startup
continues.

### Default algorithm lists

With no preset and no lists set, the key exchange, cipher and MAC lists are
ordered strongest first, so a connection negotiates the strongest algorithm
both sides support: CNSA 1.0 algorithms first, then other modern ones, SHA-1
and CBC last.

| Category | Default, in order of preference |
| --- | --- |
| `kex` | `ecdh-sha2-nistp384`, `ecdh-sha2-nistp521`, `diffie-hellman-group18-sha512`, `diffie-hellman-group16-sha512`, `curve25519-sha256`, `curve25519-sha256@libssh.org`, `ecdh-sha2-nistp256`, `diffie-hellman-group-exchange-sha256`, `diffie-hellman-group14-sha256`, `diffie-hellman-group14-sha1` |
| `cipher` | `aes256-gcm@openssh.com`, `aes256-gcm`, `aes256-ctr`, `chacha20-poly1305@openssh.com`, `aes128-gcm@openssh.com`, `aes128-gcm`, `aes192-ctr`, `aes128-ctr`, `aes256-cbc` |
| `hmac` | `hmac-sha2-512-etm@openssh.com`, `hmac-sha2-512`, `hmac-sha2-256-etm@openssh.com`, `hmac-sha2-256`, `hmac-sha1-etm@openssh.com`, `hmac-sha1` |
| `serverHostKey` | `ssh-ed25519`, `rsa-sha2-512`, `rsa-sha2-256`, `ecdsa-sha2-nistp256`, `ecdsa-sha2-nistp384`, `ecdsa-sha2-nistp521`, `ssh-rsa` |
| `compress` | `none`, `zlib@openssh.com`, `zlib` |

The host key list keeps its earlier order, so a server with several host
keys presents the same key it did before, and saved host keys still match.

**Upgrading from an earlier release.** Earlier releases put `curve25519-sha256`,
ChaCha20-Poly1305 and SHA-256 MACs first. The lists now hold every
algorithm they held before, plus `diffie-hellman-group16-sha512` and
`diffie-hellman-group18-sha512`, so every server that connected still
connects; what is negotiated may change (for example `ecdh-sha2-nistp384`
and `aes256-gcm@openssh.com` instead of `curve25519-sha256` and
`chacha20-poly1305@openssh.com` with OpenSSH). To keep the old order, set
the lists explicitly:

```json
{
  "ssh": {
    "algorithms": {
      "kex": [
        "curve25519-sha256",
        "curve25519-sha256@libssh.org",
        "ecdh-sha2-nistp256",
        "ecdh-sha2-nistp384",
        "ecdh-sha2-nistp521",
        "diffie-hellman-group14-sha256",
        "diffie-hellman-group-exchange-sha256",
        "diffie-hellman-group14-sha1"
      ],
      "cipher": [
        "chacha20-poly1305@openssh.com",
        "aes128-gcm",
        "aes128-gcm@openssh.com",
        "aes256-gcm",
        "aes256-gcm@openssh.com",
        "aes128-ctr",
        "aes192-ctr",
        "aes256-ctr",
        "aes256-cbc"
      ],
      "hmac": [
        "hmac-sha2-256-etm@openssh.com",
        "hmac-sha2-512-etm@openssh.com",
        "hmac-sha1-etm@openssh.com",
        "hmac-sha2-256",
        "hmac-sha2-512",
        "hmac-sha1"
      ]
    }
  }
}
```

Or with environment variables: `WEBSSH2_SSH_ALGORITHMS_KEX`,
`WEBSSH2_SSH_ALGORITHMS_CIPHER` and `WEBSSH2_SSH_ALGORITHMS_HMAC` set to
the same lists, comma-separated.

### SSH Algorithm Audit (`ssh.algorithmAudit`)

Off by default. When enabled, every SSH connection logs an
`ssh_algorithms_negotiated` event once its handshake (key exchange, before
authentication) completes, naming the
negotiated key exchange, host key, cipher, MAC and compression, the target
host and port, and the connection id (never credentials). Sent through
syslog, it gives an inventory of what each target actually negotiates.

Set `profile` to check each negotiated set against a list of allowed
algorithms. A set inside the profile logs at `info`; one outside it logs at
`warn`, naming the out-of-profile categories in `data.outOfProfile`.

```json
{
  "ssh": {
    "algorithmAudit": {
      "enabled": true,
      "profile": "cnsa1"
    }
  }
}
```

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | boolean | `false` | Log `ssh_algorithms_negotiated` on each SSH handshake |
| `profile` | string or object | unset | A preset name (`cnsa1`, `modern`, `strict`, `legacy`, `strongest-first`), or explicit lists |

A preset profile allows that preset's `kex`, `serverHostKey`, `cipher` and
`hmac` lists. Explicit lists name the categories to check (`kex`,
`serverHostKey`, `cipher`, `mac`); a category left out isn't checked:

```json
{
  "ssh": {
    "algorithmAudit": {
      "enabled": true,
      "profile": {
        "kex": ["ecdh-sha2-nistp384", "diffie-hellman-group16-sha512"],
        "cipher": ["aes256-gcm@openssh.com", "aes256-ctr"]
      }
    }
  }
}
```

The profile only checks and logs: connections are never refused for it. To
restrict what is negotiated, set `ssh.algorithms` (for example
`"preset": "cnsa1"`). The profile applies only while `enabled` is `true`.
An AEAD cipher (`aes*-gcm`, `chacha20-poly1305@openssh.com`) has no separate
MAC, so the event reports `mac` as `null` and the MAC category isn't checked
for it. A rekey isn't logged again.

An invalid `enabled` value logs an `algorithm_audit_config_invalid` warning
and turns the audit off; an invalid profile logs the same warning and is
dropped, so no check runs. Startup continues. The environment variables
`WEBSSH2_SSH_ALGORITHM_AUDIT` and `WEBSSH2_SSH_ALGORITHM_AUDIT_PROFILE`
override these keys (see
[ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md#ssh-algorithm-audit)).

### Basic Auth Allowed Hosts (`ssh.basicAuthAllowedHosts`)

A browser resends cached HTTP Basic Auth credentials on every request to
WebSSH2, including a navigation that a link on another site starts. So
credentials sent with `GET /ssh/host/:host` are used for an automatic login
only when the target (host and port) is allowed:

- `ssh.basicAuthAllowedHosts` set: the target matches an entry.
- Unset or empty, and `ssh.host` set: the target is `ssh.host` on `ssh.port`.
- Unset or empty, no `ssh.host`, and `ssh.allowedSubnets` set: any target
  (the subnet check still runs when connecting).
- Otherwise: no target.

For any other target the page still opens, with the host and port filled in,
and asks for credentials; the Basic Auth credentials are not stored or used.
POST logins and server-configured credentials (`user.*`, pinned to
`ssh.host`/`ssh.port`) are not affected.

- `ssh.basicAuthAllowedHosts` (string[], default: unset): entries are
  `host`, `host:port`, `[ipv6]`, `[ipv6]:port` or a bare IPv6 address. A bare
  host means `ssh.port`. Hosts are compared case-insensitively and otherwise
  exactly: no wildcards, CIDR ranges, trailing-dot or address-form
  normalisation (`::1` does not match `0:0:0:0:0:0:0:1`); a bracketed IPv6
  host in the URL (`/ssh/host/[::1]`) matches the address. An invalid entry
  logs a `basic_auth_hosts_config_invalid` warning and is dropped; startup
  continues.
- An empty list (`[]`, or an empty environment variable) counts as unset.
  A list whose entries are all invalid, or a value that is not a list,
  allows **no** target (it does not fall back to the unset rules) and logs
  a warning.
- Env var: `WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS`, comma-separated or a JSON
  array.

```json
{
  "ssh": {
    "basicAuthAllowedHosts": ["server1.example.com", "server2.example.com:2222", "[fd00::5]:22"]
  }
}
```

> **Upgrading:** Basic Auth links to `/ssh/host/:host` now auto-connect only to an allowed target. With `ssh.basicAuthAllowedHosts` unset, that is `ssh.host`/`ssh.port` when `ssh.host` is set, or any host when only `ssh.allowedSubnets` is set. Any other target opens the login form with the host prefilled, and the browser's Basic Auth credentials are not used. To restore your deep links, list their targets in `ssh.basicAuthAllowedHosts` (`WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS`), for example `["server1.example.com", "server2.example.com:2222"]`.

> **Upgrading (cross-site links, [#721](https://github.com/billchurch/webssh2/issues/721)):** a Basic Auth link from another site (`Sec-Fetch-Site: cross-site` or `same-site`) to a target that isn't allowed no longer logs the user out: it opens the login form and the login stored for an allowed target stays. After a failed SSH login, such a link opens the login form instead of the browser's Basic Auth prompt (`401`), and it no longer replaces a login made by POST (SSO) with the browser's Basic Auth. Links from the gateway's own pages, typed URLs and clients without `Sec-Fetch-Site` behave as before. No setting changes; see [ROUTES.md](../api/ROUTES.md#http-basic-auth-behavior).

### SSH Stream Backpressure and Output Limits

**New in v2.4.0** - Prevent OOM crashes from high-volume SSH output streams.

Control resource usage when SSH commands or shell sessions generate large amounts of data (e.g., `cat large_file.txt` or `cat /dev/urandom | base64`).

#### Configuration Options

- `ssh.maxExecOutputBytes` (number, default: `10485760` = 10MB): Maximum bytes buffered for exec command output. When exceeded, output is truncated with a `[OUTPUT TRUNCATED]` message.

- `ssh.outputRateLimitBytesPerSec` (number, default: `0` = unlimited): Rate limit for shell stream output in bytes per second. When non-zero, SSH streams are throttled to prevent overwhelming the WebSocket connection and browser. Set to `0` to disable rate limiting.

- `ssh.socketHighWaterMark` (number, default: `16384` = 16KB): High-water mark for output queued to one browser. The SSH or telnet stream pauses when the queue reaches it and resumes below a quarter of it. It applies on every Socket.IO transport: the WebSocket send buffer, or on HTTP long-polling the output the browser has not fetched yet. While an SSH shell is paused, the gateway holds at most what is left of the channel's window (2 MiB, fixed in the SSH library) plus 64 KiB of read buffer: it no longer re-opens the window while output waits. An SSH server that sends past the window it was granted is disconnected. Output that arrives in small SSH packets (for example a program that prints one byte at a time) is merged into blocks of up to 16 KiB as it arrives, on shells and execs, so what the gateway holds costs about its bytes rather than one object per packet; exec output is kept in one growing buffer; and each Engine.IO packet queued for a browser counts 128 bytes besides its data towards this high-water mark.

- `ssh.maxQueuedInputBytes` (number, default: `4194304` = 4MB): Terminal input one socket may have waiting for an SSH or telnet peer that is not reading it: in the shell stream, in the connection's TCP socket, and merged in the gateway while those drain. Past it the socket gets an `ssherror` and is disconnected. Typing and pastes stay far below it; a script that sends many megabytes faster than the peer reads them can reach it.

- `ssh.maxConcurrentExecs` (number, default: `4`): `exec` requests one socket may have running at once. Further requests are refused with an `ssherror`. An exec holds its slot until its output has been sent, so one socket holds at most this many times `2 × maxExecOutputBytes` of exec output.

- `ssh.maxTotalExecOutputBytes` (number, default: `134217728` = 128MB): Process-wide. Output the gateway holds before sending it, across all sockets: exec output being collected, shell-backend (`ssh.sftp.backend: "shell"`) command output, and SFTP download read-ahead. When a new piece does not fit, execs and shell-backend commands that hold more than the one asking are stopped (largest first, with a "Server busy" error); if that is not enough, the new one is stopped instead. SFTP read-ahead is never stopped this way, because reads already sent keep their buffers; a download that cannot get room for even one read fails with `SFTP_RATE_LIMITED`.

- `ssh.maxTotalQueuedInputBytes` (number, default: `67108864` = 64MB): Process-wide. Terminal input queued towards SSH and telnet peers, across all sockets (each socket's share is what `ssh.maxQueuedInputBytes` counts), plus SFTP upload chunks waiting for the server to acknowledge them. When new input does not fit, sockets holding more than the sender are disconnected, largest first; if that is not enough, the sender is (an upload chunk that does not fit is refused with `SFTP_RATE_LIMITED`).

- `ssh.maxTotalQueuedOutputBytes` (number, default: `134217728` = 128MB): Process-wide. Output queued for browsers that have not taken it yet (the WebSocket send buffer, or on HTTP long-polling what the browser has not fetched), plus what a paused shell stream has buffered from the peer behind it, across all sockets; it is re-measured once a second. An exec result needs room here before it is queued. When the total passes it, the sockets of the client holding the most are disconnected, and what was queued for them is dropped at once.

- `ssh.memoryHighWaterPercent` (number, default: `70`) and `ssh.memoryLowWaterPercent` (number, default: `55`): the process-level memory backstop. About every 250 ms the gateway compares its memory with a ceiling: the V8 heap limit, and the container's cgroup memory limit when there is one (counting the cgroup's own usage, which includes kernel socket buffers), whichever is closer. At the high-water mark it refuses new sockets and logins ("Server busy") and disconnects the sockets holding the most memory in the budgets above, largest first, dropping what is queued for them, until usage is back under the low-water mark. It never disconnects a socket that holds little, and never when four sockets or fewer are connected, so a high baseline alone sheds nobody. A refusal is always decided on a fresh sample, and sampling continues while memory is over the mark even with no socket connected, so new sockets are accepted again as soon as usage falls under the low-water mark. Over the mark with nothing left to shed, what remains is often garbage that V8 has not collected (a gateway that refuses everything allocates nothing, so nothing prompts a collection); the backstop then forces a full garbage collection, at most once every 10 seconds, and decides again on a new sample. It uses `globalThis.gc` when node runs with `--expose-gc` (the Docker image and `npm start` do; set `NODE_OPTIONS=--expose-gc` or add the flag when you start `dist/index.js` yourself), and otherwise `v8.queryObjects()`, which runs a full collection before it scans the heap and prints one `ExperimentalWarning` the first time. Each change is logged as a `memory_pressure` event with counts only, including how many collections were forced (`forced_gc`) and how (`gc_method`).

- `ssh.maxSocketsPerClient` (number, default: `32`) and `ssh.maxTotalSockets` (number, default: `2000`): open Socket.IO connections, on the SSH and telnet paths together, logged in or not. A client address (IPv6 by its /64) may hold at most `maxSocketsPerClient`, and the gateway at most `maxTotalSockets`; a handshake past either is refused with HTTP 403 before Engine.IO creates a connection (the browser shows a connection error), and a slot is free again as soon as a connection closes. The client address is resolved like everywhere else in the socket layer: the TCP peer, or the `X-Forwarded-For` address when the peer is a proxy trusted by `http.trustProxy`. Why these defaults: a browser tab holds one connection, so 32 leaves room for many tabs and a few people sharing one address, while one address can no longer open thousands; 2,000 open connections is far above what one gateway serves interactively, and, with `ssh.maxPreLoginMessageBytes`, bounds what connections that never log in can hold. Refusals are logged as `socket_limit` (`data.limit`: `connections_per_client` or `connections_total`) at most once every 10 seconds per limit, with the number refused since the last record. **Behind a reverse proxy, set `http.trustProxy`.** Without it every visitor has the proxy's address, so while `http.trustProxy` is not set the per-address limit is not applied to connections whose TCP peer is a loopback, private (RFC 1918), unique local (IPv6 `fc00::/7`) or link-local address, which is where a proxy usually connects from; `maxTotalSockets` still applies, and the first such connection logs one `security_posture` warning (`reason: socket_per_client_limit_off`). Public peers keep the per-address limit. Setting `http.trustProxy` turns the per-address limit on for every visitor, counted by its own address. Raise `maxSocketsPerClient` when many people reach the gateway from one public address (a NAT).

- `ssh.maxPreLoginMessageBytes` (number, default: `131072` = 128 KiB, at least `1024`): the largest single Socket.IO message a connection may send before it has logged in. Socket.IO's own limit of 1 MB applies once the login succeeds (terminal pastes and SFTP upload chunks need it). One message may also arrive in at most 256 TCP reads before login and 2,048 after (each read is held as its own buffer until the message is complete, so a message sent one byte per segment would cost hundreds of bytes per byte; a 64 KiB key is about 50 full-size segments and a 1 MB paste about 724): past that a WebSocket is closed (1008) and a long-polling request is dropped. On WebSocket, one message may also be split into at most 128 fragments before login and 16,384 after, for the same reason (Chromium sends a 128 KiB message in 2 or 3 fragments and a 1 MB one in about 16); past that it is closed (1008) too. The limit is the Socket.IO server's own message size, so every new WebSocket and polling transport starts with it (including a WebSocket that is still an unconfirmed upgrade of a polling session), and a successful login raises it to 1 MB on that connection's transport and on any transport it upgrades to later. An over-long message is refused while it arrives: on WebSocket, the frame's declared length is checked before its payload is buffered and the connection is closed (WebSocket close code 1009); on HTTP long-polling, a request body over the limit is answered with HTTP 413 and dropped once that many bytes have been read, and the browser client then drops the connection. The default leaves room for the largest private key a login may carry (64 KiB) with its JSON escaping. With the defaults, connections that never log in can hold at most about `maxTotalSockets` × 128 KiB (256 MiB) of unread messages, instead of 2,000 × 1 MB.

- `ssh.maxPreLoginSockets` (number, default: `0` = derived): how many Socket.IO connections that have not logged in may be open at once, SSH and telnet together. A connection counts from its handshake until its login succeeds or it closes. When the limit is full, a new handshake is still admitted and the oldest connection that has not logged in is closed instead (`socket_limit`, `data.limit: connections_pre_login_replaced`, at most once every 10 seconds), so holding every place takes a constant stream of new connections; a logged-in connection is never closed for this. The bundled client opens its connection when the user submits the login form and logs in at once, so a user who spends minutes typing holds no connection meanwhile. A connection that has not logged in and sends nothing, not even its answer to the server's heartbeat, for the ping interval (25 s) plus 20 s is closed. At `0` it is 25 % of the memory limit (the cgroup limit, else the machine's memory) divided by four pre-login messages (512 KiB with the default `maxPreLoginMessageBytes`), at least 64: 256 with 512 MiB, 512 with 1 GiB, 2,048 with 4 GiB. Why four: a connection that has not logged in can hold a nearly complete message on a WebSocket upgrade probe, another on a probe being closed, one in a long-polling request body, plus its own objects (measured: about 0.3 MiB per such connection under attack). A WebSocket the gateway closes is destroyed when its peer has not answered the close frame within 1 second (the WebSocket library waits 30 seconds by default), and a probe that never completes its upgrade is closed after Engine.IO's 10-second upgrade timeout. What this does not prevent: an attacker opening new connections faster than logins complete can close the connections of users still logging in (measured: at 1,000 and 3,000 new connections a second, see the PR notes); set `http.trustProxy`, limit connections and their rate per client at the reverse proxy (nginx `limit_conn`, `limit_req`) and, where you can, put an authentication front before the gateway.

**Upgrade note (session limit).** Releases after 6.3.0 limit how many logged-in sessions run at once, on by default and derived from the memory limit: **76 sessions with a 512 MiB container, 153 with 1 GiB, 307 with 2 GiB, 614 with 4 GiB** (60 % of the limit at 4 MiB per session), and one client address to max(8, ceil(that / 8)) of them (**20 with 1 GiB**). A gateway that runs more sessions at once refuses further logins ("Server busy: session limit reached") once a limit is reached. If you run more concurrent sessions, set `ssh.maxSessions` (`WEBSSH2_SSH_MAX_SESSIONS`) and `ssh.maxSessionsPerClient` (`WEBSSH2_SSH_MAX_SESSIONS_PER_CLIENT`), or give the container more memory. Without a container memory limit the number is derived from the machine's memory. Behind a reverse proxy, set `http.trustProxy`.

- `ssh.maxSessions` (number, default: `0` = derived) and `ssh.sessionReserveBytes` (number, default: `4194304` = 4 MiB, at least 65536): how many logged-in sessions (SSH or telnet) the gateway runs at once. A login that succeeded takes a session slot, which the socket keeps (also across a re-login) until it disconnects; a login that fails or has not completed holds none. While every slot is taken a login is refused with "Server busy: session limit reached, try again shortly"; no session is ever closed to make room. A `socket_limit` record (`data.limit: sessions`, with the number refused since the last record) is written at most once every 10 seconds. With `maxSessions` at `0` the number is derived from the memory limit: the container's cgroup memory limit, or the machine's memory when there is none, times 60 %, divided by `sessionReserveBytes`. That gives 76 sessions with 512 MiB, 153 with 1 GiB, 307 with 2 GiB and 614 with 4 GiB. Why: a session's SSH server can fill its channel window (2 MiB, fixed in the SSH library) the moment its shell opens, and the kernel keeps what the browser has not read; hundreds of sessions doing that in the same second outrun any shedding, so the bound has to be on sessions. `sessionReserveBytes` is what one session is assumed to hold at worst (measured: about 2.4 MiB per session whose server floods while its browser does not read). Set `maxSessions` to a number to choose the limit yourself, for example on a host without a container limit or when you size memory per session differently.

- `ssh.maxSessionsPerClient` (number, default: `0` = derived): how many of those sessions one client address may hold. At `0` it is max(8, ceil(`maxSessions` / 8)): 10 with 512 MiB, 20 with 1 GiB, 39 with 2 GiB, 77 with 4 GiB. A login past it gets "Server busy: session limit reached for your address" (`socket_limit`, `data.limit: sessions_per_client`, at most once every 10 seconds). Addresses are resolved and exempted as for `ssh.maxSocketsPerClient`: with `http.trustProxy` set, each visitor by its own address (IPv6 by /64); with `http.trustProxy` unset, a loopback, private, unique-local or link-local peer (most likely a reverse proxy that every visitor shares) is not held to it, only to `maxSessions`.
- **What the session limits do not prevent.** An attacker who can log in (on the default configuration, to an SSH server of its own, since the gateway may connect anywhere) from many addresses, or from one private address behind a proxy while `http.trustProxy` is unset, can fill `maxSessions` and keep new logins refused for as long as its sessions stay open. No session is closed for it, and memory stays bounded. Against that: set `ssh.allowedSubnets` so the gateway only reaches your own SSH servers (an attacker then needs real credentials), put an authentication front (SSO or Basic Auth at the reverse proxy) before the gateway, limit connections per client at the proxy (nginx `limit_conn`), and set `http.trustProxy` so per-address limits see each visitor.

The per-socket limits can be multiplied by opening many sockets; the three process-wide totals bound that. Their defaults sit far above what normal use needs at once; on a gateway with a small memory limit (512 MB or less) lower them, keeping their sum well under the heap.

These limits apply to the SSH and telnet sockets alike. A socket also runs one login at a time (a new `authenticate` closes the socket's current connection first, which is how re-authentication works), opens one shell per connection, and passes at most one resize every 50 ms to the peer.

#### Use Cases

**Prevent OOM from infinite streams:**

```json
{
  "ssh": {
    "outputRateLimitBytesPerSec": 1048576
  }
}
```

This limits shell output to 1MB/s, preventing Node.js heap exhaustion from commands like `cat /dev/urandom | base64`.

**Limit exec command output:**

```json
{
  "ssh": {
    "maxExecOutputBytes": 5242880
  }
}
```

Exec commands (via Socket.IO `exec` event) will truncate at 5MB instead of the default 10MB.

**High-throughput environments:**

```json
{
  "ssh": {
    "maxExecOutputBytes": 52428800,
    "outputRateLimitBytesPerSec": 5242880,
    "socketHighWaterMark": 65536
  }
}
```

Allows 50MB exec output, 5MB/s rate limit, and 64KB socket buffer for trusted users with high-volume workflows.

**Restricted environments:**

```json
{
  "ssh": {
    "maxExecOutputBytes": 1048576,
    "outputRateLimitBytesPerSec": 262144,
    "socketHighWaterMark": 8192
  }
}
```

Strict limits (1MB exec, 256KB/s rate, 8KB buffer) for untrusted users or resource-constrained deployments.

#### Environment Variables

These options can also be configured via environment variables:

- `WEBSSH2_SSH_MAX_EXEC_OUTPUT_BYTES`
- `WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC`
- `WEBSSH2_SSH_SOCKET_HIGH_WATER_MARK`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details.

### SFTP Configuration

The SFTP feature provides a web-based file browser for uploading and downloading files through the SSH connection.

#### Configuration Options

- `ssh.sftp.enabled` (boolean, default: `false`): Enable or disable SFTP functionality. When disabled (the default), the file browser UI is hidden.

- `ssh.sftp.maxFileSize` (number, default: `104857600` = 100MB): Maximum file size for uploads and downloads in bytes. An upload declares its size when it starts and is refused if that is larger; the bytes it then sends are counted, and the upload stops with an `SFTP_FILE_TOO_LARGE` error, its remote file closed as on a cancel, once they pass the declared size.

- `ssh.sftp.transferRateLimitBytesPerSec` (number, default: `0` = unlimited): Rate limit for file transfers in bytes per second. Set to `0` to disable rate limiting.

- `ssh.sftp.chunkSize` (number, default: `32768` = 32KB): Chunk size for file transfers. Larger chunks may improve throughput but use more memory. Valid range: 1KB - 1MB.

- `ssh.sftp.maxConcurrentTransfers` (number, default: `2`): Maximum number of simultaneous file transfers per session.

- `ssh.sftp.maxConcurrentOperations` (number, default: `8`): SFTP requests one socket may have running at once: listings, stat, mkdir, delete, upload chunks and download starts. More are refused with `SFTP_RATE_LIMITED`. The file browser sends one request at a time (an upload waits for each chunk's acknowledgement), so it stays well below this.

- `ssh.sftp.allowedPaths` (array of strings | null, default: `null`): Restrict SFTP access to specific directories. When `null`, all paths accessible by the SSH user are allowed. The tilde (`~`) and relative paths are resolved against the user's home directory, and every requested path is resolved and normalised the same way before it is checked: it must be one of the allowed directories or inside one. `~user` forms and backslashes are refused when this is set. The file browser opens at `~` when the home directory is allowed (or the list is `null`); otherwise it opens at the first allowed directory, expanded, so with `["~/uploads"]` it opens at `/home/<user>/uploads`. Its Home button goes to the same place. Paths are compared as text: a symbolic link inside an allowed directory can lead outside it, so keep links you do not trust out of allowed directories. `~` entries depend on the home directory as the server reports it (the SSH working directory on the `sftp` backend, `$HOME` on the `shell` backend), so absolute entries are the stricter choice.

- `ssh.sftp.blockedExtensions` (array of strings, default: `[]`): File extensions to block from uploads and downloads (e.g., `[".exe", ".sh"]`).

- `ssh.sftp.timeout` (number, default: `30000` = 30s): Operation timeout in milliseconds for SFTP commands.

- `ssh.sftp.backend` (`"sftp"` | `"shell"`, default: `"sftp"`): How file operations reach the server. `sftp` uses the SSH server's SFTP subsystem. `shell` is for devices without one (BusyBox, Dropbear): it runs `ls`, `cat` and `echo ~` over SSH exec channels instead, and supports listing, downloads and uploads but not `mkdir` or delete. With `shell`, file listings and dates come from parsing `ls -la`, so unusual file names or locales may be shown incorrectly.

#### Transfer and output limits

These limits are fixed (constants in `app/constants/sftp.ts`), not configuration:

- A download reads at most 4 MiB ahead of what the client has taken (32 reads of the default 32 KB chunk), and stops reading while the browser is not keeping up. Cancelling a download stops it at once; it keeps counting towards `maxConcurrentTransfers` until its reads in flight have returned.
- On the `shell` backend, a download pauses the remote `cat` while chunks are sent, and fails once it passes `maxFileSize`.
- On the `shell` backend, one command's output is capped at 8 MiB (64 KiB of error output). A command that prints more, or runs past `timeout`, fails and its channel is closed.
- A directory listing looks at most 10,000 entries and keeps at most 8 MiB of reply, counting each entry's name and full path as JSON plus 256 bytes for its other fields (so a directory at a long path, whose path every entry repeats, stops sooner): the gateway reads it batch by batch and stops at either bound (or at `timeout`), even when the server never ends it, and flags the reply `truncated`. An entry whose name is longer than 255 characters is left out and counted in `omitted`, not cut: no file system allows such a name, and a cut name would point at another file or none. The file browser shows both in its notice ("Showing first N entries (listing too large)", "N entries with an over-long name not shown"). While a listing is read its entries count towards `ssh.maxTotalExecOutputBytes`, and its reply needs room in `ssh.maxTotalQueuedOutputBytes` before it is sent; otherwise the request fails with `SFTP_RATE_LIMITED`.
- Download read-ahead and shell-backend command output also count towards the process-wide `ssh.maxTotalExecOutputBytes`. When it is full, a command fails as busy, and a download that cannot start a single read fails with `SFTP_RATE_LIMITED`.

#### Default SFTP Configuration

```json
{
  "ssh": {
    "sftp": {
      "enabled": false,
      "maxFileSize": 104857600,
      "transferRateLimitBytesPerSec": 0,
      "chunkSize": 32768,
      "maxConcurrentTransfers": 2,
      "allowedPaths": null,
      "blockedExtensions": [],
      "timeout": 30000,
      "backend": "sftp"
    }
  }
}
```

> **Note:** SFTP is disabled by default. Set `enabled` to `true` to enable the file browser functionality.

#### Use Cases

**Enable SFTP with basic settings:**

```json
{
  "ssh": {
    "sftp": {
      "enabled": true
    }
  }
}
```

This enables SFTP with all default settings (100MB file limit, no rate limiting).

**Restricted file access for shared hosting:**

```json
{
  "ssh": {
    "sftp": {
      "enabled": true,
      "maxFileSize": 52428800,
      "allowedPaths": ["~", "/var/www"],
      "blockedExtensions": [".exe", ".sh", ".bash", ".py", ".php", ".pl"],
      "transferRateLimitBytesPerSec": 1048576
    }
  }
}
```

This configuration enables SFTP, limits uploads to 50MB, restricts browsing to home and `/var/www` directories, blocks executable files, and limits transfer speed to 1MB/s.

**High-performance for trusted environments:**

```json
{
  "ssh": {
    "sftp": {
      "enabled": true,
      "maxFileSize": 524288000,
      "chunkSize": 65536,
      "maxConcurrentTransfers": 5,
      "transferRateLimitBytesPerSec": 0
    }
  }
}
```

This enables SFTP and allows 500MB files, uses 64KB chunks for better throughput, allows 5 concurrent transfers, and has no rate limiting.

**Disable SFTP (default):**

```json
{
  "ssh": {
    "sftp": {
      "enabled": false
    }
  }
}
```

SFTP is disabled by default. This configuration is only needed if you want to explicitly disable it after previously enabling it.

#### Environment Variables

These options can also be configured via environment variables:

- `WEBSSH2_SSH_SFTP_ENABLED`
- `WEBSSH2_SSH_SFTP_MAX_FILE_SIZE`
- `WEBSSH2_SSH_SFTP_TRANSFER_RATE_LIMIT_BYTES_PER_SEC`
- `WEBSSH2_SSH_SFTP_CHUNK_SIZE`
- `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_TRANSFERS`
- `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_OPERATIONS`
- `WEBSSH2_SSH_SFTP_ALLOWED_PATHS`
- `WEBSSH2_SSH_SFTP_BLOCKED_EXTENSIONS`
- `WEBSSH2_SSH_SFTP_TIMEOUT`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details on environment variable format and examples.

### Host Key Verification

SSH host key verification provides TOFU (Trust On First Use) protection against man-in-the-middle attacks. It supports three modes of operation: server-only (SQLite store), client-only (browser localStorage), and hybrid (server-first with client fallback).

> **Security:** Host key verification is disabled by default and the server logs a startup warning until it is enabled. See [Default security posture](../../SECURITY.md#default-security-posture).

#### Configuration Options

- `ssh.hostKeyVerification.enabled` (boolean, default: `false`): Enable or disable host key verification. When disabled (the default), all host keys are accepted without verification.

- `ssh.hostKeyVerification.mode` (`'server'` | `'client'` | `'hybrid'`, default: `'hybrid'`): Operational mode. `server` uses only the SQLite store, `client` uses only the browser localStorage store, `hybrid` checks the server store first and falls back to the client store for unknown keys. The mode sets sensible defaults for which stores are enabled, but explicit store flags override mode defaults.

- `ssh.hostKeyVerification.unknownKeyAction` (`'prompt'` | `'alert'` | `'reject'`, default: `'prompt'`): What happens to the key of a host that no store has any key for. `prompt` asks the user to accept or reject, `alert` allows the connection with a warning, `reject` blocks the connection. With the client store enabled (`hybrid` and `client` modes), the browser is asked first and a key it already trusts connects; then `reject` refuses a key the browser doesn't have (the user is not offered a prompt, and the server refuses an accepted unknown key), and `alert` and `prompt` both ask the user. With the client store disabled (`server` mode), `alert` allows the connection with a warning and the client is never asked.

- `ssh.hostKeyVerification.serverStore.enabled` (boolean): Whether the server-side SQLite store is active. Defaults are derived from `mode` but can be overridden explicitly.

- `ssh.hostKeyVerification.serverStore.dbPath` (string, default: `'/data/hostkeys.db'`): Path to the SQLite database file. The application opens it read-only. Use `npm run hostkeys` (from a source checkout) or `npm run hostkeys:prod` (in the Docker image) to manage keys; see [Seeding the Server Store](#seeding-the-server-store). If the server store is enabled and the file does not exist at startup, the store holds no keys (every host is unknown to it) and the server logs a warning; a file created later is opened only after a restart.

- `ssh.hostKeyVerification.clientStore.enabled` (boolean): Whether the client-side browser localStorage store is active. Defaults are derived from `mode` but can be overridden explicitly.

#### Keys are checked per host, not per key type

A store holds keys per host, port and key type, but decides per host and
port. When a store holds any key for the host, a presented key that matches
none of them is a **mismatch** (the connection is refused, as for a changed
key), also when the store holds no key of the presented type. A host is
**unknown** (and `unknownKeyAction` applies) only when the store holds no key
for it at all. Host names are compared without case, IPv6 brackets or a
trailing dot.

So that a server with several host keys presents one that is stored, the
gateway puts the host-key algorithms whose key type the server store holds
for the host first in its preference list (`ssh.algorithms.serverHostKey`),
each group in its configured order. Nothing is added to or removed from the
list. The browser store can't steer negotiation that way, because the server
doesn't know its contents before the handshake.

There is no setting to accept a new key type for a known host. To trust a
host's new key type, add it to the store: `npm run hostkeys -- --host` (or
`--known-hosts ... --commit`) for the server store, or, for the browser
store, remove the host's old key under Trusted Host Keys in Settings and
reconnect (or add the new key there by hand). A host that keeps its stored
key type and adds another needs nothing: the gateway keeps negotiating the
stored type.

**Upgrade note (releases after 6.4.0).** Earlier releases looked keys up per
key type, so a known host that presented a key of a type the store did not
hold was treated as unknown: the browser prompted for it (or
`unknownKeyAction` applied), where a changed key of the stored type was
refused. Such a key is now refused as a mismatch, in the server store and
in the browser store. And with the client store enabled,
`unknownKeyAction: 'reject'` now refuses unknown keys; it used to be ignored
and the browser prompted. What to check when upgrading:

- If you seeded the server store, it is now preferred in negotiation, so a
  host whose stored key type it still offers connects as before. A host
  that no longer offers any stored key type, or whose stored types
  `ssh.algorithms.serverHostKey` (or the preset) no longer allows, is
  refused: seed the key it now presents.
- If you changed `ssh.algorithms.serverHostKey` or the algorithm preset
  (`strongest-first`, `cnsa1`) since users stored keys in the browser, a
  host may now present another key type than the one stored and be refused;
  users remove the old key in Settings and reconnect.
- If you run `hybrid` or `client` mode with `unknownKeyAction: 'reject'`,
  only keys already in the server store or the user's browser store
  connect. Set `prompt` to keep prompting.


#### Default Host Key Verification Configuration

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": false,
      "mode": "hybrid",
      "unknownKeyAction": "prompt",
      "serverStore": {
        "enabled": true,
        "dbPath": "/data/hostkeys.db"
      },
      "clientStore": {
        "enabled": true
      }
    }
  }
}
```

> **Note:** Host key verification is disabled by default. Set `enabled` to `true` to activate it.

#### Use Cases

**Enable with hybrid mode (recommended):**

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "mode": "hybrid"
    }
  }
}
```

Server store is checked first. A host the server store has keys for is decided there: its stored key connects, any other key (of any type) is refused. For a host the server store has no key for, the client's browser store is consulted the same way. Hosts unknown to both prompt the user with `unknownKeyAction: 'prompt'` (the default) or `'alert'`, and are refused with `'reject'`.

**Server-only mode (centrally managed keys):**

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "mode": "server",
      "unknownKeyAction": "reject"
    }
  }
}
```

Only the server SQLite store is used. Unknown keys are rejected — administrators must pre-seed keys (see [Seeding the Server Store](#seeding-the-server-store)).

**Client-only mode (no server database):**

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "mode": "client"
    }
  }
}
```

Only the client browser store is used. Users manage their own trusted keys via the settings UI. Unknown hosts prompt the user, unless `unknownKeyAction` is `'reject'`: then only keys the user already stored (or added by hand in Settings) connect.

**Alert-only (log but don't block):**

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "mode": "server",
      "unknownKeyAction": "alert"
    }
  }
}
```

Unknown keys show a warning indicator but connections proceed. Useful for monitoring before enforcing.

**Override mode defaults with explicit flags:**

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "mode": "server",
      "serverStore": { "enabled": true, "dbPath": "/data/hostkeys.db" },
      "clientStore": { "enabled": true }
    }
  }
}
```

Mode is `server` but `clientStore.enabled` is explicitly set to `true`, making it behave like hybrid. Explicit flags always take precedence over mode defaults.

#### Seeding the Server Store

Use the built-in CLI tool to manage the SQLite database. From a source
checkout (with dev dependencies installed), run `npm run hostkeys`:

```bash
# Probe a host and add its key
npm run hostkeys -- --host server1.example.com

# Probe a host on a non-standard port
npm run hostkeys -- --host server1.example.com --port 2222

# Preview the keys in an OpenSSH known_hosts file (dry run)
npm run hostkeys -- --known-hosts ~/.ssh/known_hosts

# Import them
npm run hostkeys -- --known-hosts ~/.ssh/known_hosts --commit

# List all stored keys
npm run hostkeys -- --list

# Remove the keys for a host and port
npm run hostkeys -- --remove server1.example.com:22

# Use a custom database path
npm run hostkeys -- --db /custom/path/hostkeys.db --host server1.example.com
```

**In the Docker image**, `npm run hostkeys` fails: it runs the TypeScript
source through `tsx`, a dev dependency that the image doesn't include. The
image ships the compiled CLI instead; run it with `npm run hostkeys:prod`,
which takes the same options, or directly with
`node dist/scripts/host-key-seed.js` (no `--` needed). The image has no
package manager: its `npm` is a shim that runs only `hostkeys:prod`. Mount
`/data` first, or the database is lost when the container is removed:

```bash
# Against a running container
docker exec <container> npm run hostkeys:prod -- --host server1.example.com

# One-shot, before the first start
docker run --rm \
  -v hostkeys-data:/data \
  ghcr.io/billchurch/webssh2:latest \
  npm run hostkeys:prod -- --host server1.example.com
```

See [Seeding from inside the production container](../../README.md#seeding-from-inside-the-production-container)
for permissions and troubleshooting.

#### Environment Variables

These options can also be configured via environment variables:

- `WEBSSH2_SSH_HOSTKEY_ENABLED`
- `WEBSSH2_SSH_HOSTKEY_MODE`
- `WEBSSH2_SSH_HOSTKEY_UNKNOWN_ACTION`
- `WEBSSH2_SSH_HOSTKEY_DB_PATH`
- `WEBSSH2_SSH_HOSTKEY_SERVER_ENABLED`
- `WEBSSH2_SSH_HOSTKEY_CLIENT_ENABLED`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details.

- `WEBSSH2_SSH_SFTP_MAX_FILE_SIZE`
- `WEBSSH2_SSH_SFTP_TRANSFER_RATE_LIMIT_BYTES_PER_SEC`
- `WEBSSH2_SSH_SFTP_CHUNK_SIZE`
- `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_TRANSFERS`
- `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_OPERATIONS`
- `WEBSSH2_SSH_SFTP_ALLOWED_PATHS`
- `WEBSSH2_SSH_SFTP_BLOCKED_EXTENSIONS`
- `WEBSSH2_SSH_SFTP_TIMEOUT`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details on environment variable format and examples.

### Name Resolution Limits (`dns`)

A login that names its target by host name resolves it once and connects
to the addresses it got. IP addresses are never resolved. A name is looked
up in this order:

- **The hosts file** (`/etc/hosts`, cached, re-read when it changes). A
  name listed there asks no resolver, so it keeps working when DNS fails.
- **Short names and `localhost`** (`sshd-pw`, Kubernetes service names
  resolved through `ndots`/`search`) use the system resolver (`dns.lookup`,
  getaddrinfo), which applies the `resolv.conf` search domains and
  nsswitch. It runs at most `fallbackMaxInFlight` lookups at once, 1 per
  client.
- **Other names** use c-ares (A and AAAA queries, off libuv's thread pool,
  cancelled at the deadline), at most `maxPerClient` per client and
  `maxInFlight` in total. A name c-ares reports as not existing is tried
  once more with the system resolver.

A lookup that finds its path busy waits in a first-in, first-out queue, for
at most the rest of `timeoutMs`. It is refused at once only when the queue
is full: 256 waiting for c-ares and 128 for the system resolver, 32 per
client on each.

libuv gives getaddrinfo at most half of its thread pool, which has 4
threads by default. For many concurrent logins by short name, raise both
the pool and the limit together. For example, `UV_THREADPOOL_SIZE=16` in
the environment of the Node process (set before it starts), with
`dns.fallbackMaxInFlight: 8`.

```json
{
  "dns": {
    "timeoutMs": 10000,
    "attemptTimeoutMs": 5000,
    "tries": 2,
    "maxPerClient": 4,
    "maxInFlight": 64,
    "fallbackMaxInFlight": 2
  }
}
```

| Option | Default | Env var | Meaning |
| --- | --- | --- | --- |
| `dns.timeoutMs` | `10000` | `WEBSSH2_DNS_TIMEOUT_MS` | Longest wait for one name |
| `dns.attemptTimeoutMs` | `5000` | `WEBSSH2_DNS_ATTEMPT_TIMEOUT_MS` | Timeout of one c-ares query attempt (glibc's default) |
| `dns.tries` | `2` | `WEBSSH2_DNS_TRIES` | Attempts per name server |
| `dns.maxPerClient` | `4` | `WEBSSH2_DNS_MAX_PER_CLIENT` | c-ares queries one client (IPv4 address or IPv6 /64) runs at once; more wait in the queue |
| `dns.maxInFlight` | `64` | `WEBSSH2_DNS_MAX_IN_FLIGHT` | Names all clients may resolve at once |
| `dns.fallbackMaxInFlight` | `2` | `WEBSSH2_DNS_FALLBACK_MAX_IN_FLIGHT` | System resolver lookups (short names, `/etc/hosts`) at once, 1 per client; keep it at or below half of `UV_THREADPOOL_SIZE` |

See [SECURITY.md](../../SECURITY.md#name-resolution-limits).

### Telnet Configuration

> **Security Warning:** Telnet transmits all data, including credentials, in **plain text**. It should only be used on trusted networks or for connecting to legacy devices that do not support SSH. Never expose telnet endpoints to the public internet without additional network-level protections (e.g., VPN, firewall rules).

WebSSH2 includes optional telnet support for connecting to legacy devices and systems that do not support SSH. Telnet is **disabled by default** and must be explicitly enabled.

#### Configuration Options

- `telnet.enabled` (boolean, default: `false`): Enable telnet support. When `false`, all `/telnet` routes return 404.

- `telnet.defaultPort` (number, default: `23`): Default telnet port used when no port is specified in the connection request.

- `telnet.timeout` (number, default: `30000`): Connection timeout in milliseconds. If the connection cannot be established within this time, it is aborted.

- `telnet.term` (string, default: `"vt100"`): Terminal type sent during TERMINAL-TYPE negotiation. Common values include `vt100`, `vt220`, `xterm`, and `ansi`.

- `telnet.auth.loginPrompt` (string, regex, default: `"login:\\s*$"`): Regular expression pattern used to detect the login prompt. The authenticator watches incoming data for this pattern to know when to send the username.

- `telnet.auth.passwordPrompt` (string, regex, default: `"[Pp]assword:\\s*$"`): Regular expression pattern used to detect the password prompt. The authenticator watches incoming data for this pattern to know when to send the password.

- `telnet.auth.failurePattern` (string, regex, default: `"Login incorrect|Access denied|Login failed"`): Regular expression pattern used to detect authentication failure. When matched, the connection reports an authentication error.

- `telnet.auth.expectTimeout` (number, default: `10000`): Maximum time in milliseconds to wait for prompt pattern matches during authentication. If no prompt is detected within this time, the authenticator falls back to pass-through mode, forwarding raw data to the terminal.

- `telnet.allowedSubnets` (string[], default: `[]`): Restrict which hosts can be connected to via telnet. Uses the same CIDR notation format as `ssh.allowedSubnets`. When empty, all hosts are allowed.

> **How names are checked:** with `ssh.allowedSubnets` or `telnet.allowedSubnets` set, a hostname is resolved once and the server connects to an address that passed the check, never to the name again. If the name resolves to both allowed and disallowed addresses, it connects to the first allowed one in the resolver's order; if none is allowed, it refuses. IPv4-mapped IPv6 addresses (`::ffff:10.0.0.1`) are checked as IPv4, so write IPv4 rules (`10.0.0.0/8`) for them: a `::ffff:` rule no longer matches, and such a host is refused until the rule is rewritten. Host-key verification, logs and the client keep using the name. With the list empty, the name is passed through unchanged.

> **Entry format:** each entry is an address (`10.0.0.5`, `2001:db8::1`), an address with a prefix (`10.0.0.0/8`, `2001:db8::/32`) or an IPv4 wildcard (`10.0.*.*`). An IPv4 base must have four octets and the prefix must be a whole number in range (0 to 32 for IPv4, 0 to 128 for IPv6). The entries are checked when the config loads: one that does not parse (such as `172.30.1/24`) logs an `allowed_subnets_config_invalid` warning and is dropped, and the server still starts. If no entry in a non-empty list is valid, no target is allowed until the list is fixed. `0.0.0.0/0` (or `*.*.*.*`) allows every IPv4 address and `::/0` every IPv6 address; that is the same as no restriction for that family, so the server logs a `security_posture` warning at startup.

> **Security:** Empty `ssh.allowedSubnets` / `telnet.allowedSubnets` lists allow connections to ANY host (open proxy / SSRF exposure) and the server logs a startup warning until they are restricted. See [Default security posture](../../SECURITY.md#default-security-posture).

> **Telnet always asks for credentials.** Credentials kept in the browser session by the SSH routes (HTTP Basic Auth on `/ssh/host/:host`, `ssh.user.*` from the config, or a `POST /ssh` login) are for SSH only. A telnet page never connects on load with them and never shows the stored SSH host; the telnet connection prompts for a username and password, and only what the user types is sent. When a session holds such credentials, the server logs a `policy_block` event with `reason: "session_credentials_withheld"` and the credential source (`basicAuth`, `config` or `post`), never the username, password or host.

> `lockedHost`/`lockedPort` (set when a page is opened at `/ssh/host/:host`) are a browser convenience, not a security boundary: the server does not enforce them. Server-configured credentials are pinned to `ssh.host`/`ssh.port` ([#586](https://github.com/billchurch/webssh2/issues/586)), Basic Auth credentials auto-connect only to the targets `ssh.basicAuthAllowedHosts` allows, and `allowedSubnets` is the access control once it is set (empty, the default, allows any host).

#### Default Telnet Configuration

```json
{
  "telnet": {
    "enabled": false,
    "defaultPort": 23,
    "timeout": 30000,
    "term": "vt100",
    "auth": {
      "loginPrompt": "login:\\s*$",
      "passwordPrompt": "[Pp]assword:\\s*$",
      "failurePattern": "Login incorrect|Access denied|Login failed",
      "expectTimeout": 10000
    },
    "allowedSubnets": []
  }
}
```

> **Note:** Telnet is disabled by default. Set `enabled` to `true` to activate telnet support.

#### Use Cases

**Enable telnet for legacy network devices:**

```json
{
  "telnet": {
    "enabled": true,
    "defaultPort": 23,
    "term": "vt100"
  }
}
```

This enables telnet with default authentication patterns, suitable for most Linux/Unix systems and network equipment.

**Custom prompts for non-standard devices:**

```json
{
  "telnet": {
    "enabled": true,
    "auth": {
      "loginPrompt": "Username:\\s*$",
      "passwordPrompt": "Password:\\s*$",
      "failurePattern": "Authentication failed|Bad password|Access denied",
      "expectTimeout": 15000
    }
  }
}
```

Some devices use non-standard prompt text. Adjust the regex patterns to match your equipment.

**Restrict telnet to specific subnets:**

```json
{
  "telnet": {
    "enabled": true,
    "allowedSubnets": ["10.0.0.0/8", "192.168.1.0/24"],
    "timeout": 15000
  }
}
```

Only allow telnet connections to hosts within the specified private network ranges.

**Disable telnet (default):**

```json
{
  "telnet": {
    "enabled": false
  }
}
```

Telnet is disabled by default. This configuration is only needed if you want to explicitly disable it after previously enabling it.

#### Environment Variables

These options can also be configured via environment variables:

- `WEBSSH2_TELNET_ENABLED`
- `WEBSSH2_TELNET_DEFAULT_PORT`
- `WEBSSH2_TELNET_TIMEOUT`
- `WEBSSH2_TELNET_TERM`
- `WEBSSH2_TELNET_AUTH_LOGIN_PROMPT`
- `WEBSSH2_TELNET_AUTH_PASSWORD_PROMPT`
- `WEBSSH2_TELNET_AUTH_FAILURE_PATTERN`
- `WEBSSH2_TELNET_AUTH_EXPECT_TIMEOUT`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details.

### Terminal Theming (`options.theming`)

WebSSH2 includes an opt-in terminal theming system. Theming is **disabled by default** so upgrades do not change the rendered terminal appearance. See [features/THEMING.md](../features/THEMING.md) for the operator guide.

#### Configuration Options

- `options.theming.enabled` (boolean, default: `false`): Master switch for the theming system. When `false`, the settings modal hides theming controls and the terminal renders with the previous (non-themed) defaults.

- `options.theming.allowCustom` (boolean, default: `true`): When `true`, the settings modal exposes a JSON paste textarea that lets users define their own theme. User-pasted themes are stored in browser `localStorage` only and are never sent to the server. When `false`, users can only choose from the operator-supplied list.

- `options.theming.themes` (array of strings or `null`, default: `null`): Allowlist of built-in theme names. `null` exposes all built-ins. An explicit array (even empty) restricts the picker to those names only. Built-in names: `Default`, `Dracula`, `Nord`, `Solarized Dark`, `One Dark`, `Monokai`, `Gruvbox Dark`, `Tokyo Night`, `Catppuccin Mocha`. (Solarized Light is not shipped because it fails WCAG AA contrast at 4.13:1.)

- `options.theming.additionalThemes` (array of `AdditionalTheme`, default: `[]`): Operator-defined themes injected at startup. Each entry has the shape:

```text
{
  name:    string (must match /^[\w .\-()]{1,64}$/u),
  colors:  object of hex strings keyed by allowed color names,
  license: optional attribution string (max 256 chars),
  source:  optional https:// URL (max 256 chars)
}
```

Names that collide with a built-in (case-insensitive) are rejected. The reserved names `default` and `custom` are rejected. Each theme's serialized JSON must be ≤ 4 KiB. Color values must be hex (`#rgb`, `#rrggbb`, or `#rrggbbaa`). Allowed color keys are: `background`, `foreground`, `cursor`, `cursorAccent`, `selectionBackground`, `selectionForeground`, `selectionInactiveBackground`, `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white`, `brightBlack`, `brightRed`, `brightGreen`, `brightYellow`, `brightBlue`, `brightMagenta`, `brightCyan`, `brightWhite`. Entries that fail validation are dropped at startup; the rest of the array is preserved.

- `options.theming.defaultTheme` (string, default: `"Default"`): The picker's initial value. Must resolve to either a built-in (subject to `themes` filtering) or an entry in `additionalThemes`. Falls back to `"Default"` if the configured value fails the name regex.

- `options.theming.headerBackground` (`"independent"` | `"followTerminal"` | `"locked"`, default: `"independent"`): Header bar coupling. `independent` keeps the header at the configured `header.background` color (current behavior). `followTerminal` makes the header track the active terminal theme's background color. `locked` is reserved for a future "always honor configured value, even when followTerminal would otherwise apply" mode and currently behaves identically to `independent`.

#### Default Theming Configuration

```json
{
  "options": {
    "theming": {
      "enabled": false,
      "allowCustom": true,
      "themes": null,
      "additionalThemes": [],
      "defaultTheme": "Default",
      "headerBackground": "independent"
    }
  }
}
```

> **Note:** Theming is disabled by default. Set `enabled` to `true` to activate it.

#### Use Cases

**Enable theming with all built-ins:**

```json
{
  "options": {
    "theming": {
      "enabled": true
    }
  }
}
```

This enables theming with all nine built-in themes available in the picker, the JSON paste textarea visible, and the header bar in `independent` mode.

**Restrict the picker to a curated subset:**

```json
{
  "options": {
    "theming": {
      "enabled": true,
      "themes": ["Default", "Dracula", "Tokyo Night"],
      "defaultTheme": "Tokyo Night",
      "allowCustom": false
    }
  }
}
```

Only three built-ins are exposed, the user cannot paste custom themes, and the picker starts on `Tokyo Night`.

**Ship a branded theme and follow the terminal background:**

```json
{
  "options": {
    "theming": {
      "enabled": true,
      "allowCustom": false,
      "headerBackground": "followTerminal",
      "defaultTheme": "Acme Corp",
      "additionalThemes": [
        {
          "name": "Acme Corp",
          "license": "Proprietary - Acme Corp",
          "source": "https://internal.acme.example/themes/acme-corp",
          "colors": {
            "background": "#0b1220",
            "foreground": "#e6edf3",
            "cursor": "#58a6ff",
            "selectionBackground": "#1f6feb",
            "black": "#1f2937",
            "red": "#f87171",
            "green": "#4ade80",
            "yellow": "#fde047",
            "blue": "#60a5fa",
            "magenta": "#c084fc",
            "cyan": "#67e8f9",
            "white": "#e6edf3"
          }
        }
      ]
    }
  }
}
```

The branded `Acme Corp` theme is the default, the user cannot paste custom themes, and the header bar background tracks the terminal background color.

#### Environment Variables

These options can also be configured via environment variables:

- `WEBSSH2_THEMING_ENABLED`
- `WEBSSH2_THEMING_ALLOW_CUSTOM`
- `WEBSSH2_THEMING_THEMES`
- `WEBSSH2_THEMING_ADDITIONAL_THEMES` (base64-encoded JSON array)
- `WEBSSH2_THEMING_DEFAULT_THEME`
- `WEBSSH2_THEMING_HEADER_BACKGROUND`

See [ENVIRONMENT-VARIABLES.md](./ENVIRONMENT-VARIABLES.md) for details and the base64 encoding example, and [features/THEMING.md](../features/THEMING.md) for the full operator guide.
