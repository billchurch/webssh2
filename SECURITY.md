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
  requested host. Since 6.2.1 the name is resolved once and the gateway
  connects to the allowed address it checked, so a second lookup (DNS
  rebinding) or a name with several addresses cannot reach a host outside
  the list (see GHSA-c924-ph5p-5432 under
  [Who is exposed](#who-is-exposed-by-webssh2s-own-advisories)). 6.2.0 and
  earlier resolved the name again when connecting
- Prefer the narrowest CIDR ranges possible and pair them with
  network-level egress controls
- If users log in with HTTP Basic Auth, set `ssh.basicAuthAllowedHosts`
  (or `ssh.host`). With both unset and only `ssh.allowedSubnets` set, Basic
  Auth credentials go to any host inside those subnets, so on wide ranges
  someone who runs a host there can collect users' passwords through a
  cross-site link to `/ssh/host/<their host>`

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

## Who is exposed by WebSSH2's own advisories

Assessed 2026-12-05 against `main` at `dd569ba8` and the release tags
`webssh2-server-v6.2.0` to `webssh2-server-v6.4.1`. Each advisory gets a CVE
id when it is published. Versions are `webssh2-server` releases. The CVSS
score is the one on each advisory: CVSS 4.0 where marked, CVSS v3.1
otherwise.

The assessment assumes the supported deployment: WebSSH2 behind a
TLS-terminating reverse proxy (see
[Security Best Practices](#security-best-practices)). It covers two
profiles of that deployment:

- **Profile A, TLS only:** the proxy (nginx, F5 BIG-IP LTM) terminates
  HTTPS and forwards requests, with no authentication of its own. This is
  the minimum WebSSH2 supports.
- **Profile B, authentication at the proxy:** the proxy also logs users in
  (nginx `auth_basic` or `auth_request`, BIG-IP APM, client certificates).
  This is recommended but optional; WebSSH2 has no login of its own.

The severities are the advisories' base scores. They describe WebSSH2
itself and are not reduced for authentication at the proxy, because that is
optional. Where a statement about proxy behaviour rests on an assumption
rather than vendor documentation, it is marked "(assumed)".

Attacker positions used below:

- **Remote, no login**: anyone who can reach the gateway's HTTP port. WebSSH2
  has no login of its own; the SSH login is to the target, so opening the
  page, a Socket.IO connection or a login attempt needs nothing.
- **Logged-in user**: someone who completed an SSH login through the gateway
  (to any allowed host, or, with `ssh.allowedSubnets` empty, to an SSH
  server they run themselves).
- **Cross-site**: the victim's browser visits the attacker's page on another
  site.
- **Same-site**: the attacker controls a page on the gateway's registrable
  domain (a sibling subdomain or another port of the same host name).
- **Network position**: between the gateway and the SSH target.

| Advisory | CVE | CVSS | Affected | Title | Impact class | Attacker | Preconditions | Behind an HTTPS proxy: A (TLS only), B (auth at the proxy) | Fixed in | Workaround if unpatched |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [GHSA-8vgv-h45w-hjgp](https://github.com/billchurch/webssh2/security/advisories/GHSA-8vgv-h45w-hjgp) | CVE pending | 7.4 High (`AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:N/A:N`) | <= 6.2.0 | Cached Basic Auth credentials sent to any host in a link | Credential disclosure (CSRF) | Cross-site | Users log in with HTTP Basic Auth on `/ssh/host/…`, including a proxy that does its own Basic Auth and forwards `Authorization`; `ssh.allowedSubnets` empty or covering an address the attacker controls | **A:** not mitigated: the proxy forwards the navigation and the browser's `Authorization` header. **B:** worse when the proxy passes `Authorization: Basic` upstream (nginx `auth_basic`; BIG-IP APM HTTP Basic SSO, assumed): every proxy user's proxy or directory password is sent. Cookie-based proxy auth adds no header and does not stop the link. Refusing cross-site navigations to `/ssh/host/` helps in both | 6.2.1 | Upgrade. Otherwise set `ssh.allowedSubnets` and, since a name the attacker controls in DNS bypasses it up to 6.2.0 (GHSA-c924-ph5p-5432), restrict the gateway's egress with a firewall, or have the proxy refuse `/ssh/host/` paths that are not IP addresses (users connecting by IP address doesn't help: the attacker writes the link); use POST/SSO or the login form instead of Basic Auth |
| [GHSA-c924-ph5p-5432](https://github.com/billchurch/webssh2/security/advisories/GHSA-c924-ph5p-5432) | CVE pending | 5.4 Medium (`AV:N/AC:H/PR:N/UI:N/S:C/C:L/I:L/A:N`) | <= 6.2.0 (telnet: 4.2.0 to 6.2.0) | `allowedSubnets` bypass by multi-address names or DNS rebinding | Access-control bypass (SSRF) | Remote, no login, controlling DNS for a name | `ssh.allowedSubnets`, or with telnet enabled `telnet.allowedSubnets`, set and relied on; targets by host name | **A:** not mitigated: the target is inside a Socket.IO message and the bypass is on the gateway's outbound connection. **B:** limited to users who can log in to the proxy | 6.2.1 | Egress firewall on the gateway host |
| [GHSA-4x2r-m9gv-7ggr](https://github.com/billchurch/webssh2/security/advisories/GHSA-4x2r-m9gv-7ggr) | CVE pending | 8.1 High (`AV:N/AC:H/PR:N/UI:N/S:U/C:H/I:H/A:H`) | <= 6.2.0 | SSO fills the configured password for any username | Authentication bypass / credential misuse (password spraying with the operator's password) | Remote, no login, able to POST to `/ssh`. The POST origin check runs only when `http.allowedPostOrigins` or `sso.csrfProtection` is set (off by default), and passes requests with no `Origin` and no `Sec-Fetch-Site` | `sso.enabled` with both `user.name` and `user.password` set | **A:** not mitigated: curl through the proxy sends neither `Origin` nor `Sec-Fetch-Site`. **B:** SSO's usual deployment (BIG-IP APM): limited to proxy users, each of whom can still try the operator's password on other accounts; `sso.trustedProxies` changes nothing | 6.2.1 | Don't set `user.password` with SSO; make sure that password works only for `user.name` |
| [GHSA-fcw4-p77w-vrqq](https://github.com/billchurch/webssh2/security/advisories/GHSA-fcw4-p77w-vrqq) | CVE pending | 6.8 Medium (`AV:N/AC:H/PR:L/UI:N/S:U/C:H/I:H/A:N`) | 2.6.0 to 6.2.0 | SFTP `allowedPaths` confinement bypassed by tilde paths | Path traversal: file read and write outside the confinement | Logged-in user with an SFTP session | `ssh.sftp.enabled` (off by default) and an `ssh.sftp.allowedPaths` entry that starts with `~`; either SFTP backend (`sftp` or `shell`) | Not relevant: the escape happens over the gateway's SFTP session to the target | 6.2.1 | Use only absolute `allowedPaths` entries, or leave SFTP off |
| [GHSA-847x-9r23-4cwh](https://github.com/billchurch/webssh2/security/advisories/GHSA-847x-9r23-4cwh) | CVE pending | 8.2 High (CVSS 4.0, `AV:N/AC:L/AT:P/PR:N/UI:N/VC:H/VI:N/VA:N/SC:L/SI:L/SA:N`) | <= 6.3.0 | Replay types the configured SSH password into a visitor's shell | Credential disclosure | Anyone who gets the configured-credential shell (by design, every visitor) | `user.name` and `user.password` with `ssh.host`; `options.allowReplay` on (default `true` before 6.4.0) | **A:** not mitigated. **B:** limited to visitors who can log in to the proxy; each of them can still read the password | 6.4.0 | `options.allowReplay=false`; prefer `user.privateKey` |
| [GHSA-xcvr-r6r8-j8h3](https://github.com/billchurch/webssh2/security/advisories/GHSA-xcvr-r6r8-j8h3) | CVE pending | 8.7 High (CVSS 4.0, `AV:N/AC:L/AT:P/PR:N/UI:A/VC:H/VI:H/VA:N/SC:H/SI:H/SA:N`) | <= 6.3.0 | WebSocket upgrades skip `http.origins` | Cross-site WebSocket hijacking: session takeover, and credential disclosure through replay | Same-site | Another site runs on the gateway's registrable domain. What the attacker gets depends on how the victim logged in: Basic Auth or POST/SSO gives a shell and, with replay on, the password; server-configured `user.*` gives the shell any visitor gets; a form login gives only a login prompt | **A:** not mitigated: nginx and BIG-IP LTM do not check a WebSocket upgrade's `Origin` unless configured to (assumed); other applications routed by path under the gateway's host name are same-origin. **B:** not mitigated: the handshake carries the proxy session cookie, or cached proxy Basic credentials (assumed). Worse with APM forms SSO: every session holds the user's directory password, readable through replay. A rule returning `403` for a foreign `Origin` on `/ssh/socket.io/` and `/telnet/socket.io/` helps | 6.4.0 | Origin check at the proxy; a registrable domain of its own. `options.allowReplay=false` as well stops only the password leak through replay, not the hijack |
| [GHSA-3fwm-jrhg-6v5r](https://github.com/billchurch/webssh2/security/advisories/GHSA-3fwm-jrhg-6v5r) | CVE pending | 6.9 Medium (CVSS 4.0, `AV:N/AC:L/AT:P/PR:N/UI:A/VC:H/VI:N/VA:N/SC:H/SI:N/SA:N`) | 4.2.0 to 6.3.0 | Basic Auth credentials reach a telnet host | Credential disclosure (clear text, CSRF) | Cross-site, with a telnet listener inside `telnet.allowedSubnets` | `telnet.enabled` and Basic Auth logins. 4.2.0 to 6.2.0: nothing else. 6.2.1 to 6.3.0: only with `ssh.basicAuthAllowedHosts` and `ssh.host` unset and `ssh.allowedSubnets` set | **A:** not mitigated. **B:** worse when the proxy passes `Authorization: Basic` upstream (nginx `auth_basic`; APM HTTP Basic SSO, assumed): every proxy user's password is sent. Blocking `/telnet/`, or cross-site navigations to it, helps in both | 6.4.0 | Leave telnet off; don't combine Basic Auth with telnet; narrow `telnet.allowedSubnets`; on 6.2.1 to 6.3.0, set `ssh.basicAuthAllowedHosts` or `ssh.host` |
| [GHSA-639q-mwr8-8627](https://github.com/billchurch/webssh2/security/advisories/GHSA-639q-mwr8-8627) | CVE pending | 8.3 High (CVSS 4.0, `AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:L/VA:H/SC:N/SI:L/SA:L`) | <= 6.3.0 | Each Socket.IO connection leaks a syslog connection | Denial of service (port and CPU exhaustion) | Remote, no login | `logging.syslog.enabled` | **A:** not mitigated: Socket.IO connections pass through one to one; a per-client limit on new connections slows one client, not many, and leaked connections stay open until a restart. **B:** limited to users who can log in to the proxy | 6.4.0 | Disable syslog forwarding: the only workaround that stops it. Rate-limiting new connections at the proxy only slows it; leaked connections stay open until a restart |
| [GHSA-v4mm-j7f7-xpff](https://github.com/billchurch/webssh2/security/advisories/GHSA-v4mm-j7f7-xpff) | CVE pending | 8.7 High (CVSS 4.0, `AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:H/SC:N/SI:N/SA:N`) | <= 6.3.0 | Unbounded per-socket and per-channel buffering | Denial of service (memory exhaustion, one crash) | Remote, no login (sessions, sockets, host-key prompt); logged-in user (output, input, exec, re-login, SFTP, telnet) | None for most routes; telnet, SFTP and the host-key client prompt add routes when enabled | **A:** not mitigated: the memory is held inside WebSSH2, so body-size limits and proxy buffering don't help. **B:** the no-login routes close to outsiders; the routes that need an SSH login stay open to proxy users | 6.4.0 | None blocks it; upgrade. A memory limit plus restart policy contains and recovers; authentication in front removes only the no-login routes (logged-in users keep the SSH, telnet and SFTP routes); `ssh.allowedSubnets` does not affect the no-login routes; leave telnet, SFTP and the host-key prompt off |
| [GHSA-86h2-845q-xqfr](https://github.com/billchurch/webssh2/security/advisories/GHSA-86h2-845q-xqfr) | CVE pending | 6.8 Medium (`AV:N/AC:H/PR:N/UI:R/S:U/C:H/I:H/A:N`) | <= 6.3.0 | Session fixation, GET login CSRF, cross-site logout, DNS stall | Session fixation; login CSRF; cross-site logout (cookie wipe); denial of service | Same-site or plain-HTTP network attacker (fixation); cross-site (CSRF, logout); remote, no login (DNS) | Fixation: another site on the same host name or registrable domain, or plain HTTP. DNS stall: logins by host name | **A:** HTTPS with HSTS enabled at the proxy (it has to be added) removes the plain-HTTP fixation attacker; sibling subdomains, other ports and co-hosted paths can still plant a cookie. The cross-site logout gets worse: `Clear-Site-Data` works only over HTTPS and also wipes the proxy's cookies (BIG-IP APM `MRHSession`). **B:** login CSRF and logout still run in the victim's authenticated browser (assumes APM returns the user to the requested URL after logon); the DNS stall is limited to proxy users. Refusing cross-site `GET /ssh/clear-credentials` and query strings carrying `password` helps in both | 6.4.0 | A registrable domain of its own; block those GETs at the proxy; local caching resolver with short timeouts |
| [GHSA-j5fx-qf3p-6gvg](https://github.com/billchurch/webssh2/security/advisories/GHSA-j5fx-qf3p-6gvg) | CVE pending | 5.9 Medium (CVSS 4.0, `AV:N/AC:H/AT:P/PR:N/UI:A/VC:H/VI:L/VA:N/SC:N/SI:N/SA:N`) | 4.1.0 to 6.4.0 | Pinned host key bypassed by another key type | Host-key verification bypass (MITM) | Network position | `ssh.hostKeyVerification.enabled` (off by default; with it off, any MITM works anyway) | Not relevant: the attack is between the gateway and the target | 6.4.1 | `mode: server`, `unknownKeyAction: reject`, and seed every key type each host offers |

Each entry below says what an attacker gains, from where, and under which
settings, then what each proxy profile changes. A profile A proxy does not
inspect Socket.IO messages, tell a cross-site request from a same-site one,
or change how WebSSH2 handles credentials, so it mitigates none of these on
its own. Where a specific proxy rule helps, the entry names it. Three things
apply to every entry:

- **Authentication at the proxy** (profile B) turns "anyone who can reach
  the gateway" into "anyone who can log in to the proxy". It does not help
  against bugs triggered by the victim's own browser, because that browser
  already carries the proxy's credentials.
- **A proxy can make things worse.** A proxy that passes an
  `Authorization: Basic` header to WebSSH2 hands it the user's proxy or
  directory password (GHSA-8vgv-h45w-hjgp, GHSA-3fwm-jrhg-6v5r); BIG-IP APM
  forms SSO stores a password in every session (GHSA-xcvr-r6r8-j8h3); and
  `Clear-Site-Data` from the gateway also clears the proxy's own cookies
  (GHSA-86h2-845q-xqfr).
- **`http.trustProxy` unset.** Every client then has the proxy's address.
  Since 6.4.0, per-address limits (connections, sessions, DNS lookups, log
  rate limits) are skipped for loopback and private peers while
  `http.trustProxy` is unset, and otherwise put all users in one bucket. Set
  it to the proxy's addresses so the 6.4.0 limits apply per client (see
  [Running behind a reverse proxy](#running-behind-a-reverse-proxy-httptrustproxy)).

### GHSA-8vgv-h45w-hjgp: cached Basic Auth credentials sent to any SSH host in a link

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-8vgv-h45w-hjgp).
CVE pending. **Credential disclosure** (CWE-352, CWE-522). Fixed in 6.2.1.

Up to 6.2.0, `GET /ssh/host/<host>` stored HTTP Basic Auth credentials in
the session with the host from the URL, and the page connected with them.
Browsers resend cached Basic Auth credentials on any top-level navigation,
including one another site starts, so a link to
`https://<gateway>/ssh/host/attacker.example` sent a Basic Auth user's SSH
username and password to the attacker's SSH server. You were exposed if your
users log in with Basic Auth and `ssh.allowedSubnets` was empty (the
default) or covered an address the attacker controls. Since 6.2.1, Basic
Auth connects only to `ssh.basicAuthAllowedHosts`, else `ssh.host`, else a
host inside a non-empty `ssh.allowedSubnets`. That last rule is by design
and still applies (see
[No target-host restrictions by default](#no-target-host-restrictions-by-default)):
set `ssh.basicAuthAllowedHosts` when users log in with Basic Auth. Until you
upgrade, `ssh.allowedSubnets` alone is not enough, because a name the
attacker controls in DNS can bypass it up to 6.2.0 (GHSA-c924-ph5p-5432):
restrict the gateway's egress as well, or have the proxy refuse
`/ssh/host/` paths that are not IP addresses. Users connecting by IP address
doesn't help: the attacker writes the link.

**Behind an HTTPS reverse proxy.** Profile A does not help: the proxy forwards the
navigation and the browser's `Authorization` header unchanged. Profile B
makes it worse when the proxy passes an `Authorization: Basic` header to
WebSSH2: nginx `auth_basic` (nginx passes request headers upstream by
default) or BIG-IP APM with HTTP Basic SSO (assumed: that APM inserts the
header on every request, cross-site navigations included). WebSSH2 reads
that header as SSH credentials, so every user who has logged in to the
proxy is exposed, not only those who chose Basic Auth, and the password
sent is their proxy or directory password (reproduced with a forwarded
header against 6.2.0). Cookie-based proxy authentication (APM without Basic
SSO, nginx `auth_request`) adds no header, and does not stop the link
either, because the victim's browser carries the proxy session. In both
profiles a proxy rule that refuses `Sec-Fetch-Site: cross-site` navigations
to `/ssh/host/`, or allows only listed hosts in that path, prevents it.

### GHSA-c924-ph5p-5432: `allowedSubnets` bypass through host names

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-c924-ph5p-5432).
CVE pending. **Access-control bypass, SSRF** (CWE-367). Fixed in 6.2.1.

Up to 6.2.0, the gateway checked a host name against `ssh.allowedSubnets`
by resolving it, allowed it if any address matched, and then let the SSH
library resolve the name again. Anyone who controls DNS for a name could
return one allowed and one disallowed address, or answer the second lookup
differently (DNS rebinding), and reach SSH servers outside the allowed
ranges. This needs no gateway login, only the ability to start one.
With telnet enabled, `telnet.allowedSubnets` was checked with the same
function and then the name was connected to, so it could be bypassed the
same way (telnet exists since 4.2.0); the same change fixed it.
Only deployments that set `allowedSubnets` are affected; with it empty
there was no restriction to bypass. Since 6.2.1 the name is resolved once
and the gateway connects to the address it checked.

**Behind an HTTPS reverse proxy.** Profile A cannot help: the target travels inside a
Socket.IO message and the bypass happens on the gateway's own outbound
connection. Profile B limits it to users who can log in to the proxy. An
egress firewall on the gateway host stops it in both.

### GHSA-4x2r-m9gv-7ggr: SSO fills the configured password for any username

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-4x2r-m9gv-7ggr).
CVE pending. **Authentication bypass and credential misuse** (CWE-287,
CWE-522). Fixed in 6.2.1.

Up to 6.2.0, with `sso.enabled` and both `user.name` and `user.password`
set, a `POST /ssh` that named a `username` but no `password` got
`user.password` filled in and was treated as server-configured. The
connection stayed pinned to `ssh.host`, but with the caller's username, so
anyone who could POST could try the operator's password on every account on
that host, `root` included. The POST origin check (ADR 0001) does not stop
this: it runs only when `http.allowedPostOrigins` is set or
`sso.csrfProtection` is on (off by default), and even then it accepts a
request with neither `Origin` nor `Sec-Fetch-Site`, such as one from curl or
a script. Since 6.2.1 the password is filled in only when the POST names no
username or exactly `user.name`.

**Behind an HTTPS reverse proxy.** This is the deployment SSO is built for (BIG-IP APM,
or a portal posting to WebSSH2). Profile A does not help: a request from
curl through the proxy has neither `Origin` nor `Sec-Fetch-Site`. Profile B
limits the attack to users who can log in to the proxy, provided WebSSH2 can
be reached only through it; any of them can still try the operator's
password on other accounts. Listing the proxy in `sso.trustedProxies` does
not change this.

### GHSA-fcw4-p77w-vrqq: SFTP `allowedPaths` confinement bypassed by tilde paths

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-fcw4-p77w-vrqq).
CVE pending. **Path traversal: file read and write outside the configured
directories** (CWE-22). Affects 2.6.0 to 6.2.0; fixed in 6.2.1. Reported
by [NotAFlightRisk](https://github.com/NotAFlightRisk); thank you.

Up to 6.2.0, when any `ssh.sftp.allowedPaths` entry started with `~`, the
path check accepted every requested path that started with `~/`, so
`allowedPaths: ["~/uploads"]` opened the whole home directory (`~/.ssh`,
shell history, `~/.bashrc`). Normalisation kept a leading `..` after `~/`,
so `~/../../../etc/passwd` passed as well, and the expanded absolute path
was not checked again before the list, stat, mkdir, delete, upload or
download ran. Both SFTP backends expanded it the same way: `sftp` and
`shell` (`resolveTildePath`). A user with an SFTP session could therefore read and write
anywhere the SSH account may. You were exposed if SFTP is enabled
(`ssh.sftp.enabled`, off by default) and `allowedPaths` has an entry that
starts with `~`. Absolute-only entries were not bypassed this way, and with
`allowedPaths` unset there is no confinement to escape. It matters most
where a shared or server-configured account offers SFTP to users meant to
stay in one directory. Since 6.2.1 each path is resolved to the
absolute path the operation will use (`~` and relative paths against the
remote home directory, never above `/`) and must be an allowed directory or
inside one; `~user` forms and backslashes are refused in that mode, and the
shell backend puts `--` before paths so none is read as an option.

**Behind an HTTPS reverse proxy.** Not relevant in either profile: the escape happens over
the gateway's SFTP session to the target, and the advisory already assumes
a logged-in user.

### GHSA-847x-9r23-4cwh: credential replay discloses the configured SSH password

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-847x-9r23-4cwh).
CVE pending. **Credential disclosure** (CWE-200, CWE-522). Fixed in 6.4.0.

With `user.name` and `user.password` set, every visitor gets a shell on
`ssh.host` as that account, by design. Up to 6.3.0, `options.allowReplay`
defaulted to `true`, and the replay control typed the session's password
into the visitor's own terminal, where `read -s x; echo "$x"` shows it. The
same applied to the password SSO fills in for a POST without credentials.
With the password, a visitor can log in to the target directly, outside the
gateway's logs, and try it elsewhere. Since 6.4.0, replay is off by default
and never sends server-configured passwords.

**Behind an HTTPS reverse proxy.** Profile A does not change what a visitor sees.
Profile B narrows the visitors to users who can log in to the proxy, but
every one of them can still read the password.

### GHSA-xcvr-r6r8-j8h3: Socket.IO WebSocket upgrades skip `http.origins`

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-xcvr-r6r8-j8h3).
CVE pending. **Cross-site WebSocket hijacking: session takeover and
credential disclosure** (CWE-346, CWE-1385). Fixed in 6.4.0.

Up to 6.3.0, `http.origins` was passed to Socket.IO only as CORS, which
covers long-polling but not WebSocket upgrades. A page on the same site as
the gateway (a sibling subdomain or another port) could open a WebSocket
with the victim's `SameSite=Lax` session cookie, let the gateway auto-connect
with the credentials stored in that session, run commands as the victim and,
with replay on (the default then), read the password. A page on another
registrable domain could not: the browser does not send the cookie, and
polling was refused by CORS.

You were exposed if another site you don't fully trust shares the
gateway's registrable domain. Only credentials stored in the session by an
HTTP login are used for the auto-connect, so what the attacker gets depends
on how the victim logged in:

- **Basic Auth on `/ssh/host/…`, or a `POST /ssh` (including SSO):** a shell
  as the victim and, with replay on, their password (with a key login, the
  shell only).
- **Server-configured `user.*` credentials:** the same shell any visitor
  gets.
- **The login form:** only a login prompt; a typed login is not stored in
  the session.

Since 6.4.0 every handshake must carry the page's signed token or come from
an origin listed in `http.origins`.

**Behind an HTTPS reverse proxy.** Profile A does not help: neither nginx nor BIG-IP LTM
checks the `Origin` of a WebSocket upgrade unless configured to (assumed: the
vendor documentation does not say either way), and after the upgrade nginx
only tunnels frames. A proxy that serves other applications under the
gateway's host name (path-based routing) puts them on the same origin, which
no origin check can separate. Profile B does not help either: the same-site
page's WebSocket carries the victim's proxy session cookie (a same-site
request sends even `SameSite=Strict` cookies) or cached proxy Basic Auth
credentials (assumed: this follows from the WebSocket and Fetch standards,
not tested in a browser). It makes things worse with BIG-IP APM forms-based
SSO, which posts each user's own password to `POST /ssh/host/…`: every
session then holds a password, and with replay on the hijacking page can
read the user's directory password. In both profiles a proxy rule that
returns `403` on `/ssh/socket.io/` and `/telnet/socket.io/` when `Origin` is
not the gateway's own origin prevents it.

### GHSA-3fwm-jrhg-6v5r: Basic Auth credentials reach a telnet host

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-3fwm-jrhg-6v5r).
CVE pending. **Credential disclosure in clear text** (CWE-522, CWE-863).
Fixed in 6.4.0.

Affects 4.2.0 (when telnet arrived) to 6.3.0. The telnet namespace shares
the HTTP session, and its auto-login used the Basic Auth credentials stored
there, connecting to the host and port the SSH route stored with them and
checking that target only against `telnet.allowedSubnets`, never
`ssh.allowedSubnets`. A cross-site link could therefore make a Basic Auth
user's browser send their username and password, unencrypted, to a telnet
host the attacker controls inside `telnet.allowedSubnets`:

- **4.2.0 to 6.2.0:** any deployment with telnet enabled and Basic Auth
  logins, because the stored target is any host named in a
  `/ssh/host/<host>` link. This also bypassed `ssh.allowedSubnets` and
  `ssh.host`.
- **6.2.1 to 6.3.0:** only with `ssh.basicAuthAllowedHosts` and `ssh.host`
  unset and `ssh.allowedSubnets` set. Basic Auth credentials are then stored
  for any target, since `ssh.allowedSubnets` is checked only when the SSH
  connection is made. Setting `ssh.basicAuthAllowedHosts` or `ssh.host`
  closes it.

Deployments with telnet disabled (the default) are not affected. Since
6.4.0 telnet never logs in with
credentials from a Basic Auth or `POST /ssh` (including SSO) login, or with
server-configured `user.*` credentials; the user types telnet credentials.
Before 6.4.0, POST/SSO and `user.*` credentials also reached telnet, but only
for the target already stored with them (the posted host, or
`ssh.host`/`ssh.port`), never one an attacker chose.

**Behind an HTTPS reverse proxy.** Profile A does not help: the link is an ordinary
navigation and the telnet socket an ordinary WebSocket. Profile B makes it
worse in the same way as GHSA-8vgv-h45w-hjgp: a proxy that passes an
`Authorization: Basic` header to WebSSH2 (nginx `auth_basic`, BIG-IP APM HTTP
Basic SSO, assumed) makes every proxy user's password the one sent. In both
profiles a proxy that blocks `/telnet/`, or refuses cross-site navigations
to it (`Sec-Fetch-Site: cross-site`), prevents it.

### GHSA-639q-mwr8-8627: syslog connection leak per Socket.IO connection

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-639q-mwr8-8627).
CVE pending. **Denial of service** (CWE-400, CWE-772). Fixed in 6.4.0.

Up to 6.3.0, with `logging.syslog.enabled`, each Socket.IO connection
opened its own connection to the collector and never closed it. Opening and
dropping sockets in a loop needs no login and exhausted the gateway's
ephemeral ports in about 25 seconds, after which it stayed at 100% CPU
until restarted; the collector got the flood too. The per-socket log rate
limit reset with every socket for the same reason. Deployments without
syslog forwarding (the default) are not affected. Since 6.4.0 the process
holds one syslog connection and keeps rate limits across sockets.

**Behind an HTTPS reverse proxy.** In profile A, Socket.IO connections pass through
nginx and BIG-IP LTM one to one, so the proxy does not reduce the leak; a
per-client limit on new connections to `/ssh/socket.io/` (nginx `limit_req`
or `limit_conn`) slows one client but not many, and leaked collector
connections stay open until the gateway restarts; only disabling syslog
forwarding stops the leak. Profile B limits it to users
who can log in to the proxy.

### GHSA-v4mm-j7f7-xpff: unbounded per-socket and per-channel buffering

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-v4mm-j7f7-xpff).
CVE pending. **Denial of service by memory exhaustion** (CWE-400,
CWE-770). Fixed in 6.4.0.

Up to 6.3.0, nothing bounded what one socket or channel held in memory, and
a default gateway could be run out of memory in seconds. Some routes need no
login: credential-less `POST /ssh` sessions (about 100 kB each, up to
10,000, kept 24 hours, which also evicted logged-in users), and, with the
host-key client prompt on, a prompt left unanswered that crashed the
process about 30 seconds after the connection closed. The others need an SSH
login, which with `ssh.allowedSubnets` empty can be to a server the
attacker runs: a long-polling client that stops polling, a peer that stops
reading input, many concurrent `exec`s, repeated `authenticate`, and, when
enabled, telnet subnegotiation and SFTP downloads. Since 6.4.0
per-socket, per-client and process-wide budgets apply, and `http.trustProxy`
is needed for the per-client ones behind a proxy.

**Behind an HTTPS reverse proxy.** In profile A the memory is held inside WebSSH2, so
proxy buffering and body-size limits (nginx `client_max_body_size`) do not
help, connection limits only slow an attacker, and a proxy does not stop a
long-polling client from not polling. Profile B removes the routes that need
no login (anonymous `POST /ssh` sessions, the host-key prompt) for anyone
who cannot log in to the proxy; the routes that need an SSH login remain
open to its users.

### GHSA-86h2-845q-xqfr: session fixation, GET login CSRF, cross-site logout and DNS stall

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-86h2-845q-xqfr).
CVE pending. **Session fixation, login CSRF, cross-site logout, and denial
of service** (CWE-384, CWE-352). Fixed in 6.4.0.

Up to 6.3.0:

- **Session fixation.** The session id was not renewed at login. A page
  that can set the gateway's cookie (a sibling subdomain, another port of
  the same host name, or a network attacker on plain HTTP) could plant an
  id and later use the victim's logged-in session.
- **Login CSRF.** A cross-site GET link with `host`, `username` and
  `password` in the query logged the victim's browser in to the attacker's
  host, where what they type goes to the attacker. The POST origin check
  does not apply to GET.
- **Cross-site logout.** Any page could load `/ssh/clear-credentials`,
  whose `Clear-Site-Data: "cookies"` wipes every cookie of the gateway's
  registrable domain, other applications' included.
- **DNS stall.** Slow lookups were queued, so one client could block every
  login by host name for minutes. No login is needed.

Since 6.4.0 the session is renewed at login, URL credentials get
`400`, cross-site logout gets `403`, and lookups have per-client limits (see
[Name resolution limits](#name-resolution-limits) and
[Session cookie](#session-cookie)).

**Behind an HTTPS reverse proxy.** In profile A, HTTPS with HSTS enabled at
the proxy (it has to be added; a proxy does not send it by default) stops
the plain-HTTP network attacker from planting a session cookie, but pages on
sibling subdomains, other ports, or other applications the proxy serves
under the same host name still can. Give the gateway a registrable domain of
its own: a host name of its own is not enough, because a sibling subdomain
can set a cookie for the parent domain. HTTPS makes the cross-site logout worse: browsers honour
`Clear-Site-Data` only over HTTPS, so one image tag also deletes the proxy's
own cookies on that domain (for example BIG-IP APM's `MRHSession`), logging
the user out of every application behind it. Profile B does not stop the
login CSRF or the logout, which run in the victim's authenticated browser
(assumed for APM: that after a logon it returns the user to the requested
URL, so the link still lands); it limits the DNS stall to users who can log
in to the proxy. In both profiles a proxy can refuse cross-site
`GET /ssh/clear-credentials` and query strings with `password`,
`privateKey` or `passphrase`; it cannot fix the fixation or the DNS
stall.

### GHSA-j5fx-qf3p-6gvg: pinned host key bypassed by another key type

[Advisory](https://github.com/billchurch/webssh2/security/advisories/GHSA-j5fx-qf3p-6gvg).
CVE pending. **Host-key verification bypass, enabling a man-in-the-middle**
(CWE-295). Fixed in 6.4.1.

From 4.1.0, when host-key verification was added, up to 6.4.0, the
host-key stores looked keys up by host, port and key type. A known host that presented a key of a type not stored was treated as
unknown, not as a mismatch, so an attacker between the gateway and the
target could turn a refused key into a prompt the user may accept, or into
`unknownKeyAction`. In `hybrid` and `client` modes `unknownKeyAction:
reject` did not apply to keys the browser had not stored. Only deployments
that enabled host-key verification relied on it; with it off (the default)
any key is accepted anyway. Since 6.4.1 keys are decided per host and
port.

**Behind an HTTPS reverse proxy.** Not relevant in either profile: the proxy is on the
browser side, the attack between the gateway and the target. Authentication
at the proxy only narrows who can start connections.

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

Images on Docker Hub, GHCR and Quay.io are signed with cosign (keyless, GitHub OIDC)
and carry SLSA build provenance, and so does the release tarball, whose
Sigstore bundle is a release asset. The `.sha256` asset only detects
corruption. To check an image or tarball before you deploy it, see
[Verifying releases](docs/security/verifying-releases.md); the design is
[ADR 0014](docs/adr/0014-keyless-signatures-and-provenance-for-releases.md).

The Quay.io push stores no credential either: the publish jobs log in as a
Quay.io organization robot through OIDC federation, which trusts only jobs
of this repository's `release` environment, and get a token that lasts one
hour.

## Docker Hub credentials in CI

`docker/setup-buildx-action` pulls the BuildKit image from Docker Hub, and
Docker Hub rate-limits or refuses anonymous pulls from GitHub's shared
runners. Every job that creates a BuildKit builder (`build`, `rebuild-build`
and `docker-image-scan`) therefore logs in to Docker Hub first. The jobs that
only run `docker buildx imagetools` (`merge`, `rebuild-merge` and
`mirror-quay`) use buildx's `docker` driver, which pulls no BuildKit image at
all. `merge` and `rebuild-merge` still log in to Docker Hub, to push the
manifests; `mirror-quay` talks only to ghcr.io and quay.io and doesn't log
in to Docker Hub.

| Secret | Scope | Used by |
| --- | --- | --- |
| `DOCKER_USERNAME` | The Docker Hub account name | Every Docker Hub login |
| `DOCKER_TOKEN` | Publishing (read and write); a secret of the `release` environment only | `build` and `merge` in `docker-publish.yml`; `rebuild-build` and `rebuild-merge` in `rebuild-release-tags.yml` |
| `DOCKERHUB_DESCRIPTION_TOKEN` | Its own token for the repository description; a secret of the `release` environment | `dockerhub-description` in `docker-publish.yml` (it sets up no buildx) |
| `DOCKER_PULL_TOKEN` | A personal access token of the `DOCKER_USERNAME` account, Public Repo Read-only; a repository secret | `docker-image-scan` in `ci.yml` only |

`DOCKER_PULL_TOKEN` only raises the pull rate limit, so the PR scan never
gets the publishing token. It must belong to the `DOCKER_USERNAME` account,
because the login pairs the two. It is created for 90 days (the current one
expires around 2027-03-16). When it is missing, `docker-image-scan` skips the
login; when it has expired or been revoked, the login step fails but is
non-fatal (`continue-on-error`). Either way the job carries on and pulls
anonymously, so it fails only if Docker Hub rate-limits that anonymous pull at
*Set up buildx*, as on 2026-12-16. Replace it with a new Public Repo Read-only
token of the same account before it expires.

## Public image scan results on Quay.io

Quay.io scans every image with Clair, and on a public repository anyone can
read the results. Base-image findings this project has assessed and accepted
(see the assessments below and `.trivyignore.yaml`) show there too, with no
context. The assessments here are authoritative: a finding listed on Quay.io
is not by itself evidence that WebSSH2 is exploitable.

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
- **No package manager in the runtime image.** npm prunes the dependencies
  in a build stage; the runtime stage deletes the base image's npm, npx,
  corepack and yarn and installs none, so nothing more is fetched for it.
  See [No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).
- **Alpine packages** come from Alpine's signed repositories. The runtime
  stage upgrades a named set of them again for every commit `docker-publish` builds. See
  [Stale apk upgrade layer and BusyBox findings](#stale-apk-upgrade-layer-and-busybox-findings-2026-12-31).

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

## Acknowledgements

Thank you to the people who reported vulnerabilities to us privately:

- [NotAFlightRisk](https://github.com/NotAFlightRisk): SFTP `allowedPaths`
  confinement bypassed by tilde paths
  ([GHSA-fcw4-p77w-vrqq](https://github.com/billchurch/webssh2/security/advisories/GHSA-fcw4-p77w-vrqq)),
  fixed in 6.2.1.

Thank you for helping keep WebSSH2 and its users secure!

## Solid-js and Seroval vulnerability assessment

As of 2026-01-27, we evaluated the following vulnerabilities affecting our client dependencies:

### CVE-2026-23737 (Seroval RCE)

| Aspect            | Status                                           |
| ----------------- | ------------------------------------------------ |
| Affected versions | seroval < 1.4.1                                  |
| Our version       | seroval@1.5.0 (transitive via solid-js); 1.6.12 since the `client/` workspace (6.1.0) |
| Status            | **Not vulnerable** - already on patched version  |
| Where it ships    | Nowhere at run time: a dev entry of the client workspace, not in the built `dist/public` bundle (checked by grep, 2026-12-05) or the runtime image |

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
| Where it ships     | Client bundle: solid-js is built into `dist/public/*.js` and runs in the browser |
| Status             | **Not vulnerable** - safe coding patterns used  |

**Why we are not affected:**

- No `innerHTML` or `dangerouslySetInnerHTML` usage in the codebase
- All JSX uses Solid.js safe text binding
- Terminal output is rendered through xterm.js which safely handles escape sequences

### CVE-2026-33671 (picomatch ReDoS in bundled npm)

**Superseded 2026-12-16:** the runtime image no longer contains npm, so this
finding no longer applies to it. See
[No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).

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

**Superseded 2026-12-16:** the runtime image no longer contains npm, so this
finding no longer applies to it. See
[No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).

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

| Aspect | Status |
| --- | --- |
| Vulnerability type | Memory exhaustion via crafted binary packets declaring zero attachments |
| Affected versions | 4.0.0 – 4.2.6 |
| Our exposure | **Production** — `socket.io@4.8.3` → `socket.io-parser`; our own `overrides` pinned 4.2.6 |
| Status | **Remediated 2026-08-18** — override bumped to 4.2.7 (published 2026-07-15) |
| First release without it | 6.0.0 or earlier: every 6.x release ships 4.2.7, so no supported release was affected |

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
| First release without it | 6.0.0 or earlier: every 6.x release ships 2.0.8, so no supported release was affected |

Not exploitable in our default configuration: the server sets Express
`trust proxy` only when `http.trustProxy` is configured (unset by default), so
`proxy-addr` trusts no hops and `req.ip` is always the socket peer address. Patched regardless because it is on the production path.
2.0.8 sits inside Express's `~2.0.7` range; no override needed.

The flaw lets IPv4-mapped IPv6 addresses match IPv4 trust subnets, so only a
deployment that sets `http.trustProxy` to IPv4 subnets could be affected. The
likely effect there, a spoofed client address through `X-Forwarded-For` in
logs and per-address limits, is inferred, not tested. No 6.x release shipped
the vulnerable version.

### GHSA-2gc4-cqfq-p2gv (Engine.IO protocol revision mismatch DoS)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service via protocol revision mismatch |
| Affected versions | 6.6.0 – 6.6.9 (HIGH) |
| Our exposure | **Production** — `socket.io@4.8.3` → `engine.io@6.6.9` |
| Status | **Remediated 2026-10-06** — new `overrides` pin `engine.io@6.6.10` (published 2026-09-03) |
| First release without it | 6.0.0 or earlier: 6.0.0 ships 6.6.10, so no supported release was affected |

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
| First release without it | 6.0.0 or earlier: 6.0.0 ships 6.16.0, so no supported release was affected |

The array-limit bypass was reachable without a login: every POST body goes
through `urlencoded({ extended: true })`
(`app/middleware/body-parser.middleware.ts`), which parses with `qs`. A
reverse proxy's body-size limit bounds it but does not remove it. The
`isBuffer` DoS needs an attacker-controlled `isBuffer` property on an object
passed to `qs`; WebSSH2's request parsing was not found to reach it
(unverified). Every 6.x release already ships the fix.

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
| Our exposure | Dev toolchain only — `vitest` → `vite`, and vite is not in the runtime image. *Superseded 2026-12-16:* "the project never runs the vite dev server" held when this was written, but since the client was folded in on 2026-12-01 ([#620](https://github.com/billchurch/webssh2/pull/620)) `npm run dev` and `npm run watch` in the `client` workspace run it. The verdict stands: the dev server first ran here on `vite` 8.3.3, past these fixes (see [GHSA-p4f5-76q4-ffq7](#vite-dev-server-rce-ghsa-p4f5-76q4-ffq7--cve-2026-140097-2026-12-16)) |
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
| First release without it | 6.1.0 (engine.io 6.6.12). 6.0.0 and 6.0.1 ship 6.6.10 and are affected |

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
| First release without it | 6.2.1 (ws 8.23.0). 6.2.0 and earlier ship ws 8.21.1 and are affected |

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
| Our exposure | **Production**: `socket.io@4.8.3` → `engine.io@6.6.12`, pinned by our own `overrides`. Affected in 6.3.0 and earlier |
| Status | **Remediated 2026-12-04**: `overrides` bumped to `engine.io@6.6.13` |
| First release without it | 6.4.0 (engine.io 6.6.13). 6.1.0 to 6.3.0 ship 6.6.12, and 6.0.x ship 6.6.10, with no read counter: affected and not mitigated |

Any client that can reach the Socket.IO endpoint can send a polling body in
many small chunks, with no login. A reverse proxy's body-size limit and
request timeout bound it; whether the proxy re-sends a buffered body upstream
in the same small chunks depends on its settings (unverified).

The read counter in `app/services/pre-login-limit.ts`, which drops a polling
request body past 256 TCP reads before login and 2,048 after, landed on
2026-12-04 together with this bump and first shipped in 6.4.0. No earlier
release had it. The upstream fix moves the bound into Engine.IO itself
(`maxBufferedChunks`, default 10,000, and a 30-second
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
| First release without it | 6.2.1 (qs 6.16.1); earlier releases ship 6.16.0 but never reach the flaw |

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

## minimatch 11.0.26 and html-validate 11.30.0 (minimatch and glob advisories, 2027-01-01)

Assessed 2026-12-30 to 2027-01-01. Seven Dependabot alerts
([#120](https://github.com/billchurch/webssh2/security/dependabot/120) to
[#125](https://github.com/billchurch/webssh2/security/dependabot/125) and
[#129](https://github.com/billchurch/webssh2/security/dependabot/129)), all
MODERATE or LOW, were open on `main` for minimatch 11.0.10 and glob 14.0.6.

**webssh2 is not vulnerable to any of them.** Both packages are development
dependencies only: minimatch through `eslint`, `@eslint/config-array`,
`@typescript-eslint/typescript-estree` and `eslint-plugin-sonarjs`, and glob
through the client workspace's `html-validate`. Neither is in the production
install or the Docker image, and no first-party code imports them. The patterns,
options and paths they get are the repo's own lint configuration and files,
not untrusted input.

| Advisory | Alert | Vulnerability | Affected versions | Cleared by |
| --- | --- | --- | --- | --- |
| GHSA-p9q2-3w37-w9wr / CVE-2026-162207 (MODERATE) | [#120](https://github.com/billchurch/webssh2/security/dependabot/120) | CPU denial of service when compiling a crafted pattern (`mergeRows`) | minimatch 11.0.0 - < 11.0.25 | minimatch 11.0.26 |
| GHSA-2mvf-44v5-7m6v / CVE-2026-162249 (LOW) | [#123](https://github.com/billchurch/webssh2/security/dependabot/123) | Matcher-cache poisoning: the cache key omits options inherited through `defaults()` | minimatch 11.0.6 - 11.0.10 | minimatch 11.0.26 |
| GHSA-49wm-jrhm-7jr8 / CVE-2026-162211 (LOW) | [#124](https://github.com/billchurch/webssh2/security/dependabot/124) | Matcher-cache poisoning: `null`, `NaN` and `Infinity` limits share a cache key | minimatch 11.0.3 - 11.0.11 | minimatch 11.0.26 |
| GHSA-hp5p-9wvv-f553 / CVE-2026-162277 (MODERATE) | [#121](https://github.com/billchurch/webssh2/security/dependabot/121) | The bundled build drops an absolute `ignore` when the root has braces and `windowsPathsNoEscape` is set | glob 14.0.6 - < 14.0.8 | glob removed |
| GHSA-c2rc-mfgr-7g6v / CVE-2026-162274 (MODERATE) | [#122](https://github.com/billchurch/webssh2/security/dependabot/122) | An absolute `ignore` is bypassed when `root` contains a backslash on POSIX | glob 14.0.0 - < 14.0.9 | glob removed |
| GHSA-ph72-6qx5-m2gq / CVE-2026-162270 (MODERATE) | [#125](https://github.com/billchurch/webssh2/security/dependabot/125) | `includeChildMatches: false` builds an ignore pattern from an unescaped directory name | glob 10.4.0 - 15.0.4 | glob removed |
| GHSA-w4g8-mp59-hhc3 / CVE-2026-162268 (LOW) | [#129](https://github.com/billchurch/webssh2/security/dependabot/129) | `childrenIgnored()` is bypassed for literal path prefixes | glob 9.2.0 - < 15.0.14 | glob removed |

`npm audit` also listed GHSA-69rp-mmxg-f33g (minimatch up to 11.0.22 and
`@isaacs/nonrecursive-glob-match` up to 1.1.10) and GHSA-x3pc-7mcg-p4r2
(minimatch before 11.0.14), both MODERATE memory-retention flaws with no
Dependabot alert here. The same versions clear them.

### Remediation (2027-01-01)

- **minimatch:** the `overrides` pin moves from 11.0.10 to 11.0.26, the newest
  release past the seven-day quarantine. It stays because its parents ask for
  `^10`, which has no fix for the earlier GHSA-c859-jr93-m5j4 and
  GHSA-g3hv-75wg-m249 (see
  [December 2026](#december-2026-dependabot-moderates-qs-vitest-minimatch-glob)).
- **glob:** no 14.x release fixes [#125](https://github.com/billchurch/webssh2/security/dependabot/125) or
  [#129](https://github.com/billchurch/webssh2/security/dependabot/129).
  `html-validate` goes from `^10.17.0` to `^11.30.0`, which uses Node's own glob function, and the
  `glob` override is removed. That also removes `path-scurry`, `minipass` and
  the top-level `kleur` 4 (`prompts` keeps its own `kleur` 3).
  Keeping html-validate 10 would have needed glob 15.0.14, two majors outside its range (`^13`), with a newer `path-scurry` major.
- **Lockfile:** refreshed with `npm install --before=2026-12-25T22:15:00Z`.
  Only these versions changed, none under seven days old and none with an
  install script:

| Package | From | To | Published (UTC) |
| --- | --- | --- | --- |
| `minimatch` | 11.0.10 | 11.0.26 | 2026-12-25 21:36 |
| `@isaacs/nonrecursive-glob-match` | 1.1.0 | 1.1.13 | 2026-12-25 17:58 |
| `brace-expansion` | 5.0.12 | 5.1.6 | 2026-12-17 09:29 |
| `html-validate` | 10.17.0 | 11.30.0 | 2026-12-20 21:59 |
| `@html-validate/stylish` | 5.2.0 | 6.2.0 | 2026-12-10 19:25 |
| `@sidvind/better-ajv-errors` | 5.0.0 | 7.0.0 | 2026-05-14 09:53 |

### Release checks

- **minimatch, `@isaacs/nonrecursive-glob-match` and `brace-expansion`** were
  published by GitHub Actions trusted publishing, approved by `isaacs` (the
  first two) and `juliangruber`, the maintainers of the earlier releases, with
  SLSA provenance. minimatch's names the `v11.0.26` tag (`4b83cf06`). The
  source diffs are the fixes above, work and size limits, matching fixes
  (`..` and `.` portions, literal brackets, empty extglobs, brace sequences,
  Windows paths) and new build tooling. minimatch now loads a
  minified bundle that includes its matcher; the readable source is in the package.
- **html-validate and `@html-validate/stylish`** were published by GitLab CI
  trusted publishing, and `@sidvind/better-ajv-errors` by GitHub Actions; all
  three have the same sole maintainer, `ext`, as before. The html-validate
  changelog's breaking changes cover its API, custom metadata, unwrapped
  regular expressions in the pattern rules, and older Node.js, Jest and Vitest
  versions. None affects us: we use only its command line, with none of those
  rules, and our `engines` range is inside its own.
  Its built code adds no network, process-spawning or `eval` use over 10.17.0.
- `npm audit signatures` verifies every installed package.
- `npm audit` reports 0 vulnerabilities. The `lint` and `lint:sonar` output is
  identical to `main`, and `html-validate` still finds
  `client/client/src/index.html` and reports the same three errors as 10.17.0
  on a deliberately broken probe page.

---

## ws 8.23.4 and parse5 8.1.1 (2026-12-31)

Assessed 2026-12-31. Four HIGH ws advisories (published 2026-12-30 and
2026-12-31) and one HIGH parse5 advisory made `npm audit --audit-level=high`
fail on `main`. Both fix versions are past the seven-day quarantine, so no
exception was needed. After the change the audit and the client audit gate
pass; the MODERATE minimatch and glob findings are
[#762](https://github.com/billchurch/webssh2/issues/762).

ws is webssh2's live WebSocket server (`socket.io` → `engine.io` and
`socket.io-adapter`, and `app/socket/adapters/websocket-engine.ts`). What our
configuration enables decides the exposure:

- **`permessage-deflate` is off.** webssh2 does not set Socket.IO's
  `perMessageDeflate`, and it is off by default in Engine.IO and in the `ws`
  server. A client that offers it does not get it
  (`tests/integration/websocket-engine.vitest.ts`).
- **`allowSynchronousEvents` keeps its default, `true`.**
- **`maxBufferedChunks` is 256 before login and 2,048 after**, since 6.4.0.
- **`maxFragments` is 128 before login**, from the first release after 6.4.3,
  and the `ws` default, 16,384, after. 5.1.0 to 6.4.3 use the default before
  login too; 5.0.1 and earlier ship a `ws` without the option. On 8.23.4,
  16,384 one-byte fragments of an unfinished message hold about 3.5 MiB, over
  the 512 KiB one connection that has not logged in is budgeted; 128 fragments
  hold about 150 KiB with the largest message allowed before login (128 KiB).

### GHSA-rx28-c24h-x234 / CVE-2026-162253 (ws memory exhaustion via retained backing buffers)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: each fragment of an unfinished message keeps the whole TCP read it arrived in alive, and only its own few bytes count toward `maxPayload` |
| Affected versions | 8.0.0 - < 8.23.2 (HIGH, CVSS 7.5) |
| Needs `permessage-deflate` | No |
| Vulnerable | **Yes, in production, without a login.** 6.4.3 and earlier |
| Status | **Remediated 2026-12-31**: `ws` dependency and `overrides` pinned to 8.23.4 |
| First release without it | The first release after 6.4.3 |

Reproduced on 8.23.0 with our pre-login limits: 3,000 one-byte fragments kept
187 MiB alive; the default `maxFragments`, in force at the time, allows about
1 GiB per connection.
The message-size and `maxBufferedChunks` limits do not stop it, because each
fragment is one byte and its read is already parsed. 8.23.4 no longer
keeps the whole reads. Any client that can reach the Socket.IO endpoint
could trigger it, so it is treated as direct exploit exposure (24-hour SLA).

### GHSA-w7p6-25gg-jppr / CVE-2026-162252 (ws uncaught TypeError)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: data parsed after a frame error throws an uncaught `TypeError` that ends the process |
| Affected versions | 8.0.0 - < 8.23.2 (HIGH, CVSS 7.5) |
| Needs `permessage-deflate` | Yes, or (from 8.17.0) `allowSynchronousEvents: false`. The advisory only says that turning `permessage-deflate` off is not enough from 8.17.0; the second condition is our reading of the code |
| Vulnerable | No: neither is enabled. Without one of them `ws` parses each read synchronously, so Node's stream stops at the error before the next read is parsed |
| Status | **Remediated 2026-12-31** with ws 8.23.4 |

Checked on 8.23.0: upstream's example, with its delays shortened, crashes a
server with `permessage-deflate` on, and the same sequence does not crash one
with our options. A receiver kept parsing after the error with `permessage-deflate` or
`allowSynchronousEvents: false`, and stopped with our options.

### GHSA-8862-65x6-997w / CVE-2026-162250 (ws decompression not aborted)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: inflating a compressed frame goes on after the payload limit is exceeded |
| Affected versions | 8.0.0 - < 8.23.4 (HIGH, CVSS 7.5) |
| Needs `permessage-deflate` | Yes |
| Vulnerable | No: `permessage-deflate` is never negotiated |
| Status | **Remediated 2026-12-31** with ws 8.23.4 |

### GHSA-25qv-j4h4-x525 / CVE-2026-162251 (ws event loop blocking)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: joining a message that arrived in very many tiny reads takes quadratic time |
| Affected versions | 8.0.0 - < 8.23.4 (HIGH, CVSS 7.5) |
| Needs `permessage-deflate` | No |
| Vulnerable | 6.4.0 to 6.4.3: no in practice, `maxBufferedChunks` closes the connection past 256 reads before login and 2,048 after. **6.3.0 and earlier: yes**, they do not set that limit and `ws` allows far more |
| Status | **Remediated 2026-12-31** with ws 8.23.4 |

Measured on 8.23.0: a message in 100,000 one-byte reads blocked the event loop
for 558 ms with the `ws` default limit, and one in 2,000 reads for less than
1 ms. Upstream calls the attack impractical over plain TCP, which is what
webssh2 serves; whether a TLS reverse proxy passes tiny reads on depends on
the proxy (unverified).

### GHSA-wp8c-jm64-5g84 / CVE-2026-133245 (parse5 surrogate crash)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Denial of Service: two consecutive low surrogates in the input throw an uncaught `RangeError` |
| Affected versions | 7.0.0 - < 8.1.1 (HIGH, CVSS 7.5) |
| Our exposure | Dev toolchain only: the client build's `vite-plugin-solid` → `babel-preset-solid` → `babel-plugin-jsx-dom-expressions` → `parse5@7.3.0`. Not in the production install or the Docker image |
| Vulnerable | No: at build time it parses only the templates in the client's own source |
| Status | **Remediated 2026-12-31**: an `overrides` entry scoped to `babel-plugin-jsx-dom-expressions` pins `parse5@8.1.1`, the copy `jsdom` already used |

There is no fixed 7.x, and the newest `babel-plugin-jsx-dom-expressions`
(0.40.14) still asks for `^7.1.2`, so the override goes outside its range. The
built client is byte-identical with 7.3.0 and 8.1.1. Drop the override once
the plugin accepts 8.x.

### Release checks

- **ws 8.23.4** (published 2026-12-18) was published by `lpinca`, the
  package's sole maintainer. Its `gitHead` (`ad13b491`) is the `8.23.4` tag of
  `websockets/ws`, and the tarball's `index.js`, `wrapper.mjs`, `browser.js`,
  `package.json` and `lib/` are identical to that tag. It adds no dependencies
  and no lifecycle scripts. The diff from 8.23.0 is the four fixes, stricter
  handshake and extension checks, and small fixes in the client.
- **parse5 8.1.1** (published 2026-11-07) was published by `fb55`, a listed
  maintainer who also published its GitHub release, which names this fix. It
  was already in the lockfile, at the same integrity hash, and has no
  lifecycle scripts.

## minimatch matcher-cache proto key (GHSA-3924-r96c-gp9w, 2026-12-10)

| Aspect | Status |
| --- | --- |
| Vulnerability type | An options object with a `__proto__` key bypasses the cache-key weighting of minimatch's shared matcher cache |
| Affected component | `minimatch` >= 11.0.6, <= 11.0.9 (LOW); we pinned 11.0.8 through `overrides` |
| Our exposure | Dev toolchain only: `eslint`, `@eslint/config-array`, `@typescript-eslint/typescript-estree`, `eslint-plugin-sonarjs` and the client workspace's `glob` → `minimatch` (one hoisted copy). Not in the production install or the Docker image |
| Vulnerable | No in practice: the patterns and options come from the repo's own lint config and ignore lists, never from untrusted input, and the shipped server never loads minimatch |
| Remediation | The `overrides` pin moves to exactly `minimatch@11.0.10` (published 2026-11-30, past the seven-day quarantine); `npm ls minimatch --all` shows only 11.0.10. 11.0.11 and 11.0.12 were not taken: both were under seven days old |
| Verification | 11.0.10 is published by `isaacs` (sole maintainer, as for 11.0.8) through GitHub Actions with npm provenance attestations. The 11.0.8..11.0.10 source diff copies options into a null-prototype object and fixes numeric-range expansion inside `!()`, `*()` and `+()` extglobs; its runtime dependencies are unchanged and it has no install scripts |
| Assessed | 2026-12-10 |

---

## Vite dev-server RCE (GHSA-p4f5-76q4-ffq7 / CVE-2026-140097, 2026-12-16)

| Aspect | Status |
| --- | --- |
| Vulnerability type | A Vite dev server reachable over the network permits remote code execution and reads of files outside `server.fs.allow` (CRITICAL) |
| Affected component | `vite` >= 8.3.0, < 8.3.7 (and older lines; see the advisory). We resolved `vite` 8.3.3 with `rolldown` 1.2.12 |
| Known exploited | Yes. CISA added CVE-2026-140097 to its [Known Exploited Vulnerabilities catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) on 2026-12-11 (checked in catalog version 2026.12.16) |
| Our exposure | The dev server: `npm run dev` and `npm run watch` in the `client` workspace (both run `vite --mode development`). `vite` and `rolldown` also run in `npm run build`, in CI and in the Docker builder stage, where they produce the shipped `dist/public` bundle (see Supply chain below); `vite build` starts no network server. Not in the release tarball, the production install or the runtime image |
| Vulnerable | Yes, for developers: `client/client/src/vite.config.js` set `server.host: true`, so the dev server listened on every interface and anyone on the developer's network could run code on their machine. The vulnerability itself is in the dev server only: `vite build`, CI and the Docker build start no dev server, so they were not exposed to it. A build made on a developer machine that was compromised through it is another matter (see below). Vitest is not a way in: `vitest run` starts no network server, and `vitest --ui` or `--api`, which this project's scripts don't use, listen on localhost by default |
| Exposure window | `server.host: true` came with the client's move from Webpack to Vite, in [billchurch/webssh2_client@8c0c264](https://github.com/billchurch/webssh2_client/commit/8c0c264fa6b9b8b54d43f848c27ff5c75cd8cca7) (2025-08-28), came into this repository with the client on 2026-12-01 ([#620](https://github.com/billchurch/webssh2/pull/620), [`bd66b07`](https://github.com/billchurch/webssh2/commit/bd66b07e12a82fcdf7463d16c197238482dff77f)) and was removed on 2026-12-16 ([#742](https://github.com/billchurch/webssh2/pull/742), [`57c2cde`](https://github.com/billchurch/webssh2/commit/57c2cdef81925e9fa128497cbdfd81e20287cd30)). A dev server run in that window was on the network with whatever Vite the lockfile held, and over that time other Vite dev-server advisories for network-exposed servers applied too |
| What developers should do | `git pull`, then `npm ci` from the patched lockfile (`vite` 8.3.8, `rolldown` 1.2.19; `npm ls vite rolldown --all` shows only those) and restart any dev server still running: a running server keeps the old code. If you ran the dev server on a network others could reach (any `npm run dev` or `npm run watch` in the window above, unless the machine was firewalled), treat the machine as possibly compromised. Stop the dev server, and preserve evidence (process list, shell history, recent files, logs) before cleaning up. Look for unexpected processes, files and shell or editor startup changes. Check what the machine produced since it was exposed (commits and pushed branches, local builds and `dist/`, images or packages it published) before trusting it. Rotate the secrets reachable from it (SSH keys and agent-forwarded identities, `config.json` and `.env*` values, tokens in your shell environment, git and npm credentials, cloud CLI credentials) |
| Remediation | `client/package.json` raises the floor to `vite` `^8.3.8` and the lockfile pins 8.3.8 with `rolldown` 1.2.19 ([#742](https://github.com/billchurch/webssh2/pull/742)). Hardening (2026-12-16, [#743](https://github.com/billchurch/webssh2/issues/743)): the dev server binds `127.0.0.1` only, with LAN access opt-in per run (`-- --host <address>`) and an SSH tunnel preferred. `server.fs.allow` is the client sources, `node_modules` and Vite's dependency cache, not the whole repository, and an explicit `server.fs.deny` covers Vite's defaults and adds `config.json`, `id_*` SSH keys, `*.env`, `.netrc`, `.pgpass`, `.git-credentials`, `credentials` files and more key stores, matched in any letter case (tested against a real dev server). Vite follows symlinks, and `node_modules` links to the whole `client/` workspace, so the docs say what that exposes. `server.allowedHosts` is never `true`; extra names come from `WEBSSH2_DEV_ALLOWED_HOSTS`, which takes exact host names only. Every suffix entry (`.example.com`) is refused, since no label count tells a registrable domain from a public suffix such as `.co.uk` or `.asso.eu.org`, as are `.`, `*`, `true`, a trailing dot and a port. The check runs on Vite's resolved list, which also holds `--host` and Vite's own `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` (appended unchecked), so a dev or preview server refuses to start and names each such entry with the reason; `vite build` is not affected. `server.strictPort` keeps it on 3000. Vite's proxy forwards WebSocket upgrades without its Host check, so a proxy guard (`client/client/src/dev-proxy-guard.mjs`) refuses `/ssh/socket.io` requests with a Host Vite would not accept, that isn't canonical, or that is an unspecified address (`0.0.0.0`, `::`) (DNS rebinding), a foreign Origin, a WebSocket upgrade without Origin, or `Sec-Fetch-*` headers from another site. Limits: the guard keeps other web pages out, not other programs, so it is no defence against a device on the network under `--host`. On a plain-http `--host` address, a foreign page's no-cors GET (no Origin, no `Sec-Fetch-*`) still reaches Engine.IO polling, though it can't read the response. The WebSSH2 server itself listens on `0.0.0.0:2222` by default whatever the dev server does; the setup guide now runs it with `WEBSSH2_LISTEN_IP=127.0.0.1` and lists the dev origin in `WEBSSH2_HTTP_ORIGINS`. See `docs/development/SETUP.md` |
| No override | No root `overrides` floor for `vite` or `rolldown`. Every `vite` path (`vitest`, `vite-plugin-solid`, `@tailwindcss/vite`, the workspace) dedupes to the one 8.3.8, which `client/package.json`'s `^8.3.8` keeps from falling back, and `vite` 8.3.8 itself requires `rolldown` `~1.2.18`, the fixed Rolldown. Exact-version overrides have blocked a patch here before (the `vite` 8.1.4 pin, retired in [#589](https://github.com/billchurch/webssh2/pull/589)); a range floor would add nothing these two ranges don't already enforce |
| Verification | 8.3.7 and 8.3.8 are published by GitHub Actions trusted publishing from `vitejs/vite` with SLSA provenance (maintainers `yyx990803`, `vitebot`); `rolldown` 1.2.19 likewise, with provenance. The advisory names 8.3.7 as first patched. The fix itself is in Rolldown 1.2.18 (its release note: "rolldown_plugin_vite_resolve: escape module names in generated error"); Vite 8.3.7 takes it by raising its `rolldown` range from `~1.2.16` to `~1.2.18` ([vitejs/vite#24038](https://github.com/vitejs/vite/pull/24038), commit [`517affb`](https://github.com/vitejs/vite/commit/517affb174632db347a6a2426f12eab020277946)). Rolldown 1.2.17 was published to crates.io only, never to npm, so 1.2.18 is the first npm release with the fix. The v8.3.6..v8.3.8 compare holds only that fix, bug fixes, tests, lint and dependency updates; runtime dependencies stay `postcss`, `rolldown`, `picomatch`, `tinyglobby` and `lightningcss`, with no new install scripts |
| Assessed | 2026-12-16 |

### Supply chain: the packages [#742](https://github.com/billchurch/webssh2/pull/742) moved or added

These run when the client is built (`npm run build`, CI, the Docker builder
stage), so they could change the shipped `dist/public` bundle, not only
developers' machines. Checked 2026-12-16 against the npm registry and the
upstream repositories. `npm audit signatures` verifies registry signatures
for all 589 installed packages, and attestations for 155. None of these
packages has an install-time lifecycle script (`preinstall`, `install`,
`postinstall`), and none is marked `hasInstallScript` in the lockfile.

| Package | Version (published) | Provenance | Notes |
| --- | --- | --- | --- |
| `vite` | 8.3.3 → 8.3.8 (2026-11-11) | SLSA, GitHub Actions from `vitejs/vite` | The fix itself: first patched 8.3.7; 8.3.8 was 35 days old when adopted, so no quarantine exception was needed |
| `rolldown` | 1.2.12 → 1.2.19 (2026-11-11) | SLSA, GitHub Actions from `rolldown/rolldown` | 1.2.13, 1.2.14, 1.2.15, 1.2.16, 1.2.18 and 1.2.19 were each released by the repository's release workflow (`github-actions[bot]`); the v1.2.12..v1.2.19 compare is 164 commits. Between 1.2.12 and 1.2.19 the manifest changes only `@oxc-project/types` (=0.152.0 → =0.156.0) and adds the optional `@rolldown/binding-wasm32-wasi`; the native `@rolldown/binding-*` packages move in lockstep, each with provenance |
| `@oxc-project/types` | 0.156.0 (2026-10-27) | SLSA, from `oxc-project/oxc` | Type definitions only; exact pin from `rolldown` |
| `@rolldown/binding-wasm32-wasi` | 1.2.19 (2026-11-11) | SLSA, from `rolldown/rolldown` | Optional; installed only where no native binding fits |
| `@emnapi/core`, `@emnapi/runtime` | 2.0.0-beta.2 (2026-10-15) | SLSA, from `toyobayashi/emnapi` | Prereleases, but exact pins of the wasm32 binding, which loads only where no native binding fits; never on the CI or Docker platforms |
| `@emnapi/wasi-threads` | 2.2.0 (2026-10-05) | SLSA, from `toyobayashi/emnapi` | As above |
| `@napi-rs/wasm-runtime` | 1.2.6 (2026-10-25) | SLSA, from `napi-rs/napi-rs` | As above |
| `@tybys/wasm-util` | 0.10.5 (2026-11-16) | None (never had it) | Published by its author `toyobayashi` (also the `emnapi` author), as were earlier versions; the package's `gitHead` [`01b4967`](https://github.com/toyobayashi/wasm-util/commit/01b49676e5f3827ea9334e58d73227c60430469e) is the upstream "0.10.5" commit. Wasm32 path only |
| `tslib` | 2.9.1 (2026-10-30) | None (never had it) | Published by Microsoft's `microsoft1es` account where 2.8.1 came from `typescript-bot`; the same day, the `microsoft/tslib` v2.9.1 release was cut by `typescript-automation[bot]`. Wasm32 path only |
| `postcss` | 8.5.34 (2026-11-27) | SLSA, GitHub Actions from `postcss/postcss` | Runs in every CSS build |
| `source-map-js` | 1.3.0 (2026-11-29) | None (never had it) | Published by its maintainer `7rulnik`, as 1.2.1 and 1.2.2 were; the package's `gitHead` [`5fef0c2`](https://github.com/7rulnik/source-map-js/commit/5fef0c21dba03277e97d5bf22fc9e18d77342c5b) is the commit tagged `v1.3.0` |

Every version is past the seven-day quarantine. The three without
provenance never had it upstream; for them the controls are the publisher
continuity and source match above, the lockfile's integrity hashes and the
registry signatures.

---

## node-semver range-parsing ReDoS (GHSA-rfgr-cjwv-66j6 / CVE-2026-137201, 2026-12-16)

| Aspect | Status |
| --- | --- |
| Vulnerability type | Regular-expression denial of service when `semver` parses a crafted range string (comparator whitespace trimming) (MEDIUM) |
| Affected component | `semver` >= 7.0.0, < 7.8.6. We resolved one hoisted `semver` 7.8.5; the `@babel/core` and `@babel/helper-compilation-targets` copies are 6.3.2, outside the vulnerable range |
| Our exposure | The only production-scope dependent is `better-sqlite3` → `prebuild-install` → `node-abi`, which runs at install time, not in the server. Everything else is dev tooling (`@typescript-eslint/typescript-estree`, `eslint-plugin-n`, `eslint-compat-utils`, `eslint-plugin-sonarjs`, `html-validate`, `make-dir`). `app/` never imports `semver` |
| Vulnerable | No in practice: no code path parses a range supplied by a user; the ranges come from package metadata and the repo's own config |
| Remediation | Lockfile-only update (`npm update semver`): the hoisted copy moves 7.8.5 → 7.8.6 (published 2026-11-02, past the seven-day quarantine) and every 7.x path dedupes to it, so no override is needed. `npm ls semver --all` shows only 7.8.6 and the two 6.3.2 copies. No other dependency changes |
| Docker image | The runtime image's global npm, pinned to 11.21.2 (Dockerfile `NPM_VERSION`/`NPM_SHA256`), already vendors `semver` 7.8.6 (npm 11.21.2 declares `semver ^7.8.6`; checked in the pinned tarball, SHA-256 `8ad8563b…61f5`), so the npm pin needs no change and no `.trivyignore` entry. The image's application tree keeps one `semver`, `node-abi`'s, because `npm prune --omit=dev` keeps production dependencies; it is the hoisted copy, now 7.8.6 |
| Verification | 7.8.6 is published from `npm/node-semver` by GitHub Actions trusted publishing with SLSA provenance, as was 7.8.5 (maintainers are the npm CLI team). The 7.8.5..7.8.6 package diff replaces the `COMPARATORTRIM` regex replacement in `classes/range.js` with a linear scanner (`internal/trim-comparator-whitespace.js`) and adds a whitespace table to `internal/constants.js`; no dependencies, no install scripts |
| Assessed | 2026-12-16 |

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

**Superseded 2026-12-16:** the runtime image no longer contains npm, so this
finding no longer applies to it. See
[No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).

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

**Superseded 2026-12-16:** the runtime image no longer contains npm, so this
finding no longer applies to it. See
[No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).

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
| Vulnerability class | Out-of-bounds write in the Brotli decoder (Google Brotli 1.0.3 to 1.2.0) that Node.js bundles in `zlib`: memory corruption, memory disclosure, denial of service, possibly code execution |
| Reachability | No login needed: `body-parser` 2.x decodes `Content-Encoding: br` request bodies with `zlib.createBrotliDecompress()`, and every route parses bodies |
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

**Superseded 2026-12-16:** the runtime image no longer contains npm, so this
finding no longer applies to it. See
[No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).

On 2026-10-26 `npm audit --audit-level=high` and the `docker-image-scan`
job reported three HIGH findings.

| Advisories | Package | Fixed in | Resolution |
| --- | --- | --- | --- |
| CVE-2026-111181, GHSA-27r3-jxmh-p828 | `body-parser` 2.3.0 | 2.4.0 | **Fixed** — bumped to 2.4.0 |
| CVE-2023-54404, GHSA-mrhx-c7xc-m3w5 | `zod` 4.4.3 | 4.6.6 | **Fixed** — bumped to 4.6.6 |
| CVE-2026-109869 | `undici` 6.28.0 (bundled npm) | 6.29.1 | **Suppressed** in `.trivyignore` — no npm release vendors the fix |

**Exposure** (assessed 2026-12-05):

| CVE | Component | Class | Reachable | Assessment |
| --- | --- | --- | --- | --- |
| CVE-2026-111181 / GHSA-27r3-jxmh-p828 | `body-parser` 2.3.0 (runtime), in 6.0.0 | Denial of service: a compressed request body with trailing bytes leaves the decoder's error unhandled, which crashes the process | Yes, with no login: `app.use` mounts `urlencoded()` and `json()` with the default `inflate: true` for every route, and body parsing runs before routing | **Vulnerable in 6.0.0**: one request stopped the server (the `uncaughtException` guard exits). A pass-through proxy forwards `Content-Encoding` and does not help. Fixed in 6.0.1 (2.4.0) |
| CVE-2023-54404 / GHSA-mrhx-c7xc-m3w5 | `zod` 4.4.3 (runtime), in 6.0.0 | Denial of service: memory exhaustion when an unbounded array, set or map schema collects one issue per failing element | No: WebSSH2 uses zod only in `app/schemas/config-schema.ts`, to validate `config.json` and `WEBSSH2_*` settings at startup. Client input is never parsed with zod | **Not vulnerable**: only the operator controls that input. Updated anyway in 6.0.1 (4.6.6) |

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
`.trivyignore` now has no active entries. (Superseded: since 2026-12-02 it
holds the bundled-npm `tar` entries; see
[Base-image and bundled-npm tar findings](#base-image-and-bundled-npm-tar-findings-2026-12-02).)

**Application dependencies:** since the browser client became the `client/`
workspace ([#620](https://github.com/billchurch/webssh2/pull/620), first
released in 6.1.0), `package-lock.json` has `undici` 7.30.2, but only as a
dev entry pulled in by `jsdom` for the client tests; the other match is
`undici-types` (TypeScript type definitions with no runtime code). Neither is
installed by `npm prune --omit=dev` in the runtime image or loaded by the
server, so the application's own tree is not affected.

**Older release images:** the 6.0.1 and earlier Docker images still carry
npm 11.20.0 and its `undici` 6.28.0. That copy is only loaded by npm itself:
the application never imports from `/usr/local/lib/node_modules/npm`, and the
only in-container npm use, `npm run hostkeys:prod`, runs
`node dist/scripts/host-key-seed.js` without npm making any network request,
so neither the TLS certificate check nor TLS renegotiation is reached. The
fixed images ship with the next release.

---

## Base-image and bundled-npm tar findings (2026-12-02)

**Resolved 2026-12-16
([#739](https://github.com/billchurch/webssh2/issues/739)):** the runtime
image no longer contains npm, so the 22 `tar` entries are gone from
`.trivyignore.yaml` and the expiry steps below no longer apply. See
[No package manager in the runtime image](#no-package-manager-in-the-runtime-image-2026-12-16).
The Alpine package upgrades below still stand.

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
| CVE-2026-140118 | GHSA-343g-5v7x-x325 | 8.0.0 | Deep `linkpath` drives quadratic `getDirs()`: uncatchable out-of-memory abort (added 2026-12-10) |
| CVE-2026-140119 | GHSA-5qxq-cgm8-6j7r | 8.0.0 | Deep symlink `linkpath` reaches quadratic `getDirs()`: heap exhaustion (added 2026-12-10) |
| CVE-2026-140229 | GHSA-9239-v992-p74f | 8.0.0 | Inflated output allocated before `maxDecompressionRatio` is checked (added 2026-12-10) |

All are HIGH. Two (CVE-2026-140230 and CVE-2026-140231) are not yet in
Trivy's DB, so their severity is the advisory's. Resolution: **suppressed**
in `.trivyignore.yaml`, because no npm release vendors a fixed `tar` yet.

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

**Added 2026-12-10
([#736](https://github.com/billchurch/webssh2/issues/736)):** a Trivy DB
update brought three more HIGH findings in the same `tar` 7.5.22 copy, first
failing `docker-image-scan` on
[#735](https://github.com/billchurch/webssh2/pull/735)
([run 48542782930](https://github.com/billchurch/webssh2/actions/runs/48542782930)).
CVE-2026-140118 and CVE-2026-140119 are denial-of-service bugs in the async
extractor: a deep `linkpath` in a link entry bypasses the `maxDepth` check and
reaches the quadratic `PathReservations.getDirs()`. CVE-2026-140229 is a
denial of service where zlib, zstd or brotli output is allocated before the
`maxDecompressionRatio` check runs, and where data after the end-of-archive
marker is buffered without limit. All three are fixed only in `tar` 8.0.0, and
each needs node-tar to list or extract an attacker-supplied archive, so the
exposure above applies unchanged: nothing in the image hands npm's `tar` an
untrusted archive. They are suppressed with the rest. On 2026-12-10 npm 11.21.3
and 12.2.3 were still the newest releases and both still declare
`tar@^7.5.22`.

**Re-evaluate on each npm release:** once an npm release that vendors
`tar` >= 8.0.2 clears the quarantine (or sooner, under the CVE exception),
bump the Dockerfile npm pin and remove the 22 `tar` entries from
`.trivyignore.yaml`.

**Scoped and expiring (2026-12-10,
[#738](https://github.com/billchurch/webssh2/issues/738)):** the 22 entries
moved from bare ids in `.trivyignore` to `.trivyignore.yaml`, the YAML ignore
format of Trivy v0.70.0, which the pinned `aquasecurity/trivy-action` v0.36.0
installs and accepts as its single `trivyignores` file. Each entry lists
`paths: ['usr/local/lib/node_modules/npm/**']`, which Trivy matches against the
package's path in the image, so it hides the CVE only in npm's own tree: a
vulnerable `tar` anywhere else in the image (an application dependency, a
vendored copy, a base-image layer) still fails both image scans. Each entry
also has `expired_at: 2027-01-10`. After that date Trivy ignores the entry, the
scans fail again, and the suppression has to be re-assessed here and given a
new date (or removed). `.trivyignore` is gone: trivy-action does not accept a
YAML and a plain ignore file together, so every future suppression goes in
`.trivyignore.yaml` with a path scope and an expiry. `npm audit` in
`build-lint-test` still covers `tar` in the lockfile.

Which ignore file each scan reads:

| Scan | Ignore file |
| --- | --- |
| `docker-image-scan` (PR gate, `ci.yml`) | `.trivyignore.yaml` from the PR's tree |
| `docker-publish` build (release, push to main, manual dispatch) | main's `.trivyignore.yaml`, checked out into `scan-policy/`, so a dispatch that rebuilds an older release tag (whose tree has only `.trivyignore`) is scanned against the current policy |
| `rebuild-release-tags` | main's `.trivyignore.yaml`, sparse-checked out, as before |
| `build-lint-test` filesystem scan | none: it passes no `trivyignores`, and Trivy's default `.trivyignore` no longer exists. It scans the lockfile, which has no `tar`, and only uploads SARIF (no exit code), so nothing it reported changes |

**When the entries expire (2027-01-10):** all 22 expire together, so from that
day `docker-image-scan` fails on every PR that touches the image, and the
release and rebuild scans fail closed, so no image publishes. The expected
response is one PR that changes only `.trivyignore.yaml` and this section:

1. Check whether an npm release vendoring `tar` >= 8.0.2 has cleared the
   quarantine. If one has, bump `NPM_VERSION`/`NPM_SHA256` in the Dockerfile
   and delete the entries (and this section's suppression).
2. If not, re-check the exposure above against the current image (still only
   npm's own copy, still no untrusted tarballs), add a dated note here, and
   move `expired_at` forward by at most a month or two.

That PR changes `.trivyignore.yaml`, so its own `docker-image-scan` runs and
shows whether the new policy passes. Do the review before the date to avoid
the outage. Never drop the `paths` scope or the `expired_at` to clear a
failure.

---

## No package manager in the runtime image (2026-12-16)

Tracked in [#739](https://github.com/billchurch/webssh2/issues/739). Every
bundled-npm finding so far (`tar`, `brace-expansion`, `picomatch`, `undici`,
`ip-address`) came from the npm CLI that the runtime stage installed only so
operators could run `npm run hostkeys:prod`. No npm release vendors a fixed
`tar`, and each new `tar` CVE broke the required `docker-image-scan` until it
was suppressed.

| Component | Before | After |
| --- | --- | --- |
| npm, npx | `npm@11.21.2` installed globally (vendors `tar` 7.5.22) | Deleted; `/usr/local/bin/npm` is a shell shim |
| corepack | From `node:22-alpine` | Deleted |
| yarn 1.22 | From `node:22-alpine` (`/opt/yarn-v1.22.22`) | Deleted |
| `npm prune --omit=dev --omit=optional` | Runtime stage | `prod-deps` build stage; the runtime stage copies the pruned `node_modules` |
| `.trivyignore.yaml` | 22 `tar` entries scoped to npm's tree | Empty |

**The shim.** `docker/npm-shim.sh` is installed as `/usr/local/bin/npm`. It
accepts only `npm run hostkeys:prod [-- args]`: it drops the one `--`
separator, as npm does, and `exec`s `node dist/scripts/host-key-seed.js` with
the rest from `/srv/webssh2`. Every other invocation exits 1 and prints the
`node` command. It runs no package code, fetches nothing and reads no
tarball, so the documented operator command works unchanged on upgrade.

**Exposure after the change.** The runtime image holds no `tar` at all; the
application's production tree has none (`npm ls tar --omit=dev` is empty).
The npm, corepack and yarn trees are deleted in the runtime stage, so they
are absent from the container's filesystem and Trivy, which scans the image as
the container sees it, no longer reports their vendored packages. Their bytes
stay in the base image's lower layers (a later layer cannot shrink an earlier
one), where nothing in the running container can reach them. The image still
gets smaller, because the npm 11.21.2 install layer is gone.

**Older releases.** `rebuild-release-tags` and `docker-publish` dispatches
scan with main's `.trivyignore.yaml`. A release tag cut before this change
still installs npm, so rebuilding it now fails the scan on the `tar` findings
(fail-closed: nothing is pushed). The fix ships with the next release; rebuild
release tags from that release onward.

---

## Stale apk upgrade layer and BusyBox findings (2026-12-31)

Tracked in [#767](https://github.com/billchurch/webssh2/issues/767). On
2026-12-31 the `docker-publish` run for
[6435d4a](https://github.com/billchurch/webssh2/commit/6435d4a4c03081b2d8e393a37b460cf964dc9888)
([run 53026276695](https://github.com/billchurch/webssh2/actions/runs/53026276695))
failed its Trivy gate on both architectures, so no `main` image was pushed.

| CVE | Package | Fixed in | WebSSH2 affected? | Resolution |
| --- | --- | --- | --- | --- |
| CVE-2026-38754 (HIGH, heap overflow in the `ash` shell's `ifsbreakup()`) | `busybox`, `busybox-binsh`, `ssl_client` | 1.37.0-r33 | **No**: present, not reachable through the server | **Fixed**: the runtime stage's `apk upgrade` runs again (1.37.0-r35) |
| CVE-2026-124747 (HIGH, heap overflow in `wget` resuming an FTP download) | `busybox`, `busybox-binsh`, `ssl_client` | 1.37.0-r35 | **No**: present, never run | **Fixed**: same `apk upgrade` (1.37.0-r35) |

**Why webssh2 is not affected.** The server (`app/`) starts no child
processes, so nothing a browser or an SSH host sends reaches BusyBox. The
image starts `node` through `tini`, with no shell script in between. The one
script webssh2 documents for operators, `docker/npm-shim.sh`, quotes every
expansion, so it splits no input into fields. Neither the server nor its
startup calls `wget`. The remaining exposure is an operator who opens a shell
in the container and either feeds it crafted input or resumes a `wget`
download over FTP, where a malicious server or anyone on the network path
could exploit the flaw.

**The published 6.4.3 image.** Its two architectures carry different BusyBox
builds: on 2026-12-17 the two build jobs got different versions from Alpine's
mirror
([run 50035102260](https://github.com/billchurch/webssh2/actions/runs/50035102260)):

| Architecture | BusyBox packages | CVE-2026-38754 | CVE-2026-124747 |
| --- | --- | --- | --- |
| `linux/amd64` | 1.37.0-r34 | Fixed | Present |
| `linux/arm64` | 1.37.0-r32 | Present | Present |

Scanners will report these on 6.4.3. The assessment above applies to it: the
code is present and webssh2 does not reach it. The next release carries the
fixed packages.

**Cause.** The runtime stage's `apk add` / `apk upgrade` step came from the
publish workflow's build cache. BuildKit reuses a `RUN` layer while its
instruction and its inputs are unchanged, and a new package on Alpine's mirror
is neither.

**Fix.** The runtime stage declares the `GIT_SHA` build argument before that
step. The publish workflow already passes it, and a declared argument is part of the step's cache
key, so each new commit runs the upgrade again. Both builds of a publish run
(the one Trivy scans and the one that is pushed) pass the same value, so the
push build still reuses the scanned layer.

**What remains cached, and why that is acceptable.** A second build of the same
commit (a re-run, or a dispatch with no new commit) can still reuse that
commit's layer, and so can a `release_tag` dispatch, above all for a tag cut
before this change. The Trivy gate scans every build and fails closed on a
HIGH or CRITICAL finding that its database lists with a fix. A lower-severity
fix, or one not listed yet, can be missing until the layer is rebuilt. On
`main` the next commit that changes the image does that; a release tag gets it
from the next release. A local `docker build` passes no `GIT_SHA`; add `--no-cache`
to pick up Alpine's latest fixes.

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
| Dependency path | dev-only: `tsx` → `esbuild@0.28.1` (patched); `vitest` → `vite` (8.3.3 when assessed, 8.3.8 since [#742](https://github.com/billchurch/webssh2/pull/742); Rolldown/Oxc, no esbuild). Vite 8 lists esbuild only as an optional peer, satisfied by tsx's copy — it does not pull esbuild itself |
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
  or the Docker image, and webssh2 did not run the Vite dev server then.
  *Superseded 2026-12-16:* it has since 2026-12-01
  ([#620](https://github.com/billchurch/webssh2/pull/620)), on `vite` 8.3.3
  or later, so these fixes were already in; see
  [GHSA-p4f5-76q4-ffq7](#vite-dev-server-rce-ghsa-p4f5-76q4-ffq7--cve-2026-140097-2026-12-16).
- `npm audit --audit-level=high` reports 0 vulnerabilities.

---

**Last updated:** 2027-01-01

**Next review:** 2027-01-05
