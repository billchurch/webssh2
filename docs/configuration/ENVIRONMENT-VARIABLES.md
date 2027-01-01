# WebSSH2 Environment Variables

WebSSH2 supports comprehensive configuration through environment variables, following the [12-Factor App](https://12factor.net/config) methodology. This makes it ideal for Docker containers, Kubernetes deployments, and cloud-native applications.

## Configuration Priority

Configuration is loaded with the following priority (highest to lowest):

1. **Environment Variables** (highest priority)
2. `config.json` file
3. Built-in defaults (lowest priority)

## Environment Variable Format

All WebSSH2 environment variables use the `WEBSSH2_` prefix with underscore-delimited paths:

```bash
WEBSSH2_<SECTION>_<SETTING>=value
```

### Examples

```bash
WEBSSH2_LISTEN_PORT=3000
WEBSSH2_SSH_HOST=example.com
WEBSSH2_HEADER_TEXT="Production Environment"
```

## Complete Environment Variable Reference

### Server Configuration

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_LISTEN_IP` | string | `0.0.0.0` | IP address to bind the server to |
| `WEBSSH2_LISTEN_PORT` | number | `2222` | Port number for the web server |
| `PORT` | number | `2222` | Legacy port variable (use WEBSSH2_LISTEN_PORT) |

### HTTP Configuration

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_HTTP_ORIGINS` | array | `["*:*"]` | Origins whose pages may open the Socket.IO connection without the gateway's page token (CORS and the handshake check); wildcards match nothing (comma-separated or JSON) |
| `WEBSSH2_HTTP_ALLOWED_POST_ORIGINS` | array | unset | Origins allowed to POST credentials cross-site to the `/ssh` and `/telnet` POST routes (comma-separated or JSON). See [Credential POST origin allowlist](#credential-post-origin-allowlist) |
| `WEBSSH2_HTTP_TRUST_PROXY` | boolean, number or array | unset | Which proxies may set `X-Forwarded-*` headers (Express `trust proxy`). `true`/`false`, a hop count, or a comma-separated list of IPs, CIDR ranges and `loopback`/`linklocal`/`uniquelocal`. See [Running behind a reverse proxy](./CONFIG-JSON.md#running-behind-a-reverse-proxy-httptrustproxy) |

#### Array Format Examples

```bash
# Comma-separated format
WEBSSH2_HTTP_ORIGINS="localhost:3000,*.example.com,api.test.com"

# JSON array format
WEBSSH2_HTTP_ORIGINS='["localhost:3000","*.example.com","api.test.com"]'
```

#### Trust Proxy Examples

```bash
# Trust only the TLS-terminating proxy at 10.0.0.5 (recommended)
WEBSSH2_HTTP_TRUST_PROXY="10.0.0.5"

# Trust a proxy subnet and a proxy on the same host
WEBSSH2_HTTP_TRUST_PROXY="10.1.0.0/16,loopback"

# Trust one hop, whatever its address
WEBSSH2_HTTP_TRUST_PROXY=1
```

Leave it unset when clients connect to the gateway directly. Do not use `true`
or a hop count if clients can reach the gateway without going through the
proxy: they could then forge `X-Forwarded-Proto` and `X-Forwarded-For`. An
invalid value stops the server at startup with a config validation error.

#### Credential POST origin allowlist

`WEBSSH2_HTTP_ALLOWED_POST_ORIGINS` maps to `http.allowedPostOrigins`.
It protects `POST /ssh`, `POST /ssh/host/:host`, `POST /telnet` and
`POST /telnet/host/:host` against cross-site request forgery. It does
not affect `WEBSSH2_HTTP_ORIGINS`, which controls Socket.IO CORS.

```bash
# One portal
WEBSSH2_HTTP_ALLOWED_POST_ORIGINS="https://portal.example.com"

# Several portals, comma-separated or JSON
WEBSSH2_HTTP_ALLOWED_POST_ORIGINS="https://portal.example.com,https://intranet.example.com:8443"
WEBSSH2_HTTP_ALLOWED_POST_ORIGINS='["https://portal.example.com","https://intranet.example.com:8443"]'
```

Entry format:

- Each entry is a bare origin, `scheme://host[:port]`, with an `http` or
  `https` scheme
- Matching ignores case and the default port (`:443` / `:80`), so
  `HTTPS://Portal.Example.com:443` matches `https://portal.example.com`
- One trailing `/` is accepted and removed

The server refuses to start, and names the bad entry, if an entry has a
path, query string, fragment or user info, uses a wildcard (`*`), is
`null`, or uses another scheme. For example,
`https://portal.example.com/login`, `https://*.example.com`, `null` and
`ftp://x` all fail.

The check runs when this list is not empty, or when
`WEBSSH2_SSO_ENABLED` and `WEBSSH2_SSO_CSRF_PROTECTION` are both `true`.
When it runs, requests are judged in this order (first match wins):

| # | Request | Result |
| --- | --- | --- |
| 1 | `Sec-Fetch-Site: same-origin` | Accept |
| 2a | `Origin: null` | Reject |
| 2b | `Origin` listed in `allowedPostOrigins` | Accept |
| 2c | `Origin` present, not listed | Reject |
| 3 | Neither `Origin` nor `Sec-Fetch-Site` present | Accept (debug log) |
| 4 | Anything else (for example `Sec-Fetch-Site: same-site`, `cross-site` or `none` without a listed `Origin`) | Reject |

**With this variable unset and SSO off, cross-site credential POSTs are
accepted.** See [SECURITY.md](../../SECURITY.md#credential-post-csrf-protection)
for the full table, the SSO bypasses and worked examples.

### Content Security Policy

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `WEBSSH2_CSP_MODE` | string | `report-only` | CSP enforcement mode: `off` (no header), `report-only` (collect violations, enforce nothing), or `enforce` (block violations) |
| `WEBSSH2_CSP_REPORT_URI` | string | `/ssh/csp-report` | URI advertised in the CSP `report-uri` / `report-to` directives where browsers POST violation reports |
| `WEBSSH2_CSP_CONNECT_SRC` | array | `[]` | Extra origins added to `connect-src` (comma-separated). Use for explicit socket gateway URLs in split client/gateway deployments |
| `WEBSSH2_CSP_FRAME_ANCESTORS` | array | `["none"]` | Origins that may embed WebSSH2 in an iframe (comma-separated). `none` → `DENY`, `self` → `SAMEORIGIN`, explicit origins → omits `X-Frame-Options` |

#### CSP Array Format Examples

```bash
# Extra WebSocket origins for split deployments
WEBSSH2_CSP_CONNECT_SRC="wss://gw.example:8443,https://gw.example:8443"

# Allow same-origin embedding only
WEBSSH2_CSP_FRAME_ANCESTORS="self"

# Allow specific origin to embed
WEBSSH2_CSP_FRAME_ANCESTORS="https://dashboard.example.com"
```

#### CSP Mode Notes

- `report-only` is the default and does **not** enforce the policy — browsers send reports but are not blocked. A `security_posture` warning is logged at startup when mode is not `enforce`.
- `enforce` activates blocking. Combine with a concrete `http.origins` allowlist rather than the default wildcard `*:*`; a `security_posture` warning is logged when `enforce` is used with wildcard origins.
- `off` suppresses the CSP header entirely (not recommended for production).
- See [CONFIG-JSON.md](./CONFIG-JSON.md#content-security-policy-csp) for the full `csp` config block and rollout guidance.

### User Defaults

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_USER_NAME` | string | `null` | Default username for SSH connections |
| `WEBSSH2_USER_PASSWORD` | string | `null` | Default password for SSH connections |
| `WEBSSH2_USER_PRIVATE_KEY` | string | `null` | Default private key (base64 encoded or file path) |
| `WEBSSH2_USER_PASSPHRASE` | string | `null` | Passphrase for encrypted private keys |

These defaults are only used for the configured `WEBSSH2_SSH_HOST` and `WEBSSH2_SSH_PORT`. Requests that name another host or port get `403 Forbidden`, and the defaults are never used when no SSH host is set. See [Server-configured credentials only reach `ssh.host`](../../SECURITY.md#server-configured-credentials-only-reach-sshhost).

### SSH Configuration

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_SSH_HOST` | string | `null` | Default SSH host to connect to |
| `WEBSSH2_SSH_PORT` | number | `22` | Default SSH port |
| `WEBSSH2_SSH_LOCAL_ADDRESS` | string | `null` | Local address for SSH connections |
| `WEBSSH2_SSH_LOCAL_PORT` | number | `null` | Local port for SSH connections |
| `WEBSSH2_SSH_TERM` | string | `xterm-256color` | Default terminal type for SSH sessions (manual and auto-connect); `?sshterm=` overrides per session |
| `WEBSSH2_SSH_READY_TIMEOUT` | number | `20000` | Connection ready timeout (ms) |
| `WEBSSH2_SSH_KEEPALIVE_INTERVAL` | number | `120000` | Keep-alive interval (ms) |
| `WEBSSH2_SSH_KEEPALIVE_COUNT_MAX` | number | `10` | Maximum keep-alive count |
| `WEBSSH2_SSH_ALLOWED_SUBNETS` | array | `[]` | Allowed subnets - IPv4/IPv6 CIDR notation (comma-separated) |
| `WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS` | array | unset | Targets (`host`, `host:port`, `[ipv6]:port`) that Basic Auth credentials on `/ssh/host/:host` may auto-connect to (comma-separated or JSON). Unset or empty: `ssh.host`/`ssh.port` only, or any host when only `WEBSSH2_SSH_ALLOWED_SUBNETS` is set. Other targets get the login form. Invalid entries are dropped with a warning; if none is valid, no target is allowed. See [Basic Auth Allowed Hosts](./CONFIG-JSON.md#basic-auth-allowed-hosts-sshbasicauthallowedhosts). |
| `WEBSSH2_SSH_ALWAYS_SEND_KEYBOARD_INTERACTIVE` | boolean | `false` | Always send keyboard-interactive prompts to client |
| `WEBSSH2_SSH_DISABLE_INTERACTIVE_AUTH` | boolean | `false` | Disable interactive authentication |
| `WEBSSH2_SSH_ENV_ALLOWLIST` | array | unset | Only these environment variable names are forwarded to SSH (comma-separated or JSON). Enforced for every source (URL `?env=`, POST body). Unset forwards all valid names; an empty value forwards none. When set, caps also apply: max 50 pairs; key length ≤ 32; value length ≤ 512. |
| `WEBSSH2_AUTH_ALLOWED` | array | `password,keyboard-interactive,publickey` | Ordered allow list of SSH auth methods. Unknown tokens are ignored. If the list resolves to empty, startup fails. |
| `WEBSSH2_SSH_MAX_EXEC_OUTPUT_BYTES` | number | `10485760` (10MB) | Maximum bytes buffered for exec command output before truncation |
| `WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC` | number | `0` (unlimited) | Rate limit for shell output streams (bytes/second). `0` disables rate limiting |
| `WEBSSH2_SSH_SOCKET_HIGH_WATER_MARK` | number | `16384` (16KB) | Output queued for one browser (any Socket.IO transport) at which the terminal stream pauses; it resumes below a quarter of this |
| `WEBSSH2_SSH_MAX_QUEUED_INPUT_BYTES` | number | `4194304` (4MB) | Terminal input one socket may have waiting for an SSH or telnet peer that is not reading; past it the socket is disconnected with an error |
| `WEBSSH2_SSH_MAX_CONCURRENT_EXECS` | number | `4` | `exec` requests one socket may have running at once; more are refused with an `ssherror` |
| `WEBSSH2_SSH_MAX_TOTAL_EXEC_OUTPUT_BYTES` | number | `134217728` (128MB) | Process-wide: exec output, shell-backend command output and SFTP download read-ahead held at once; past it the largest are stopped or new ones refused |
| `WEBSSH2_SSH_MAX_TOTAL_QUEUED_INPUT_BYTES` | number | `67108864` (64MB) | Process-wide: terminal input queued towards peers and SFTP upload chunks not yet acknowledged; past it the sockets holding the most are disconnected |
| `WEBSSH2_SSH_MAX_TOTAL_QUEUED_OUTPUT_BYTES` | number | `134217728` (128MB) | Process-wide: output queued for browsers; past it the sockets holding the most are disconnected |
| `WEBSSH2_SSH_MEMORY_HIGH_WATER_PERCENT` | number | `70` | Percent of the memory ceiling (V8 heap limit or cgroup limit, whichever is closer) at which new sockets and logins are refused and the sockets holding the most are shed |
| `WEBSSH2_SSH_MEMORY_LOW_WATER_PERCENT` | number | `55` | Percent of the ceiling below which shedding stops |

### Host Key Verification

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_SSH_HOSTKEY_ENABLED` | boolean | `false` | Enable or disable SSH host key verification |
| `WEBSSH2_SSH_HOSTKEY_MODE` | string | `hybrid` | Verification mode: `server`, `client`, or `hybrid` |
| `WEBSSH2_SSH_HOSTKEY_UNKNOWN_ACTION` | string | `prompt` | Action for a host no store has any key for: `prompt`, `alert`, or `reject`. With the client store enabled, a key the browser already trusts connects, `reject` refuses any other, and `alert` prompts like `prompt` (see [CONFIG-JSON](CONFIG-JSON.md#host-key-verification)) |
| `WEBSSH2_SSH_HOSTKEY_DB_PATH` | string | `/data/hostkeys.db` | Path to the SQLite host key database (opened read-only by the app) |
| `WEBSSH2_SSH_HOSTKEY_SERVER_ENABLED` | boolean | *(from mode)* | Override: enable/disable server-side SQLite store |
| `WEBSSH2_SSH_HOSTKEY_CLIENT_ENABLED` | boolean | *(from mode)* | Override: enable/disable client-side browser store |

#### Host Key Verification Examples

**Enable hybrid mode (server-first, client fallback):**

```bash
WEBSSH2_SSH_HOSTKEY_ENABLED=true
WEBSSH2_SSH_HOSTKEY_MODE=hybrid
```

**Server-only with strict rejection of unknown keys:**

```bash
WEBSSH2_SSH_HOSTKEY_ENABLED=true
WEBSSH2_SSH_HOSTKEY_MODE=server
WEBSSH2_SSH_HOSTKEY_UNKNOWN_ACTION=reject
WEBSSH2_SSH_HOSTKEY_DB_PATH=/data/hostkeys.db
```

**Client-only (no server database needed):**

```bash
WEBSSH2_SSH_HOSTKEY_ENABLED=true
WEBSSH2_SSH_HOSTKEY_MODE=client
```

**Docker with host key database volume:**

```bash
docker run -d \
  -p 2222:2222 \
  -v /path/to/hostkeys.db:/data/hostkeys.db:ro \
  -e WEBSSH2_SSH_HOSTKEY_ENABLED=true \
  -e WEBSSH2_SSH_HOSTKEY_MODE=server \
  webssh2:latest
```

#### Mode Behavior

The `mode` sets sensible defaults for which stores are enabled:

| Mode | Server Store | Client Store |
|------|-------------|-------------|
| `server` | enabled | disabled |
| `client` | disabled | enabled |
| `hybrid` | enabled | enabled |

Explicit `WEBSSH2_SSH_HOSTKEY_SERVER_ENABLED` and `WEBSSH2_SSH_HOSTKEY_CLIENT_ENABLED` override mode defaults.

See [CONFIG-JSON.md](./CONFIG-JSON.md) for `config.json` examples and the seeding script usage.

### SFTP Configuration

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_SSH_SFTP_ENABLED` | boolean | `false` | Enable or disable SFTP file browser functionality |
| `WEBSSH2_SSH_SFTP_MAX_FILE_SIZE` | number | `104857600` (100MB) | Maximum file size for uploads/downloads in bytes |
| `WEBSSH2_SSH_SFTP_TRANSFER_RATE_LIMIT_BYTES_PER_SEC` | number | `0` (unlimited) | Transfer rate limit in bytes/second. `0` disables rate limiting |
| `WEBSSH2_SSH_SFTP_CHUNK_SIZE` | number | `32768` (32KB) | Chunk size for file transfers in bytes |
| `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_TRANSFERS` | number | `2` | Maximum concurrent file transfers per session |
| `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_OPERATIONS` | number | `8` | SFTP requests (listings, stat, mkdir, delete, upload chunks, download starts) one socket may have running at once; more are refused with `SFTP_RATE_LIMITED` |
| `WEBSSH2_SSH_SFTP_ALLOWED_PATHS` | array | `null` (all paths) | Restrict SFTP access to specific directories (comma-separated or JSON) |
| `WEBSSH2_SSH_SFTP_BLOCKED_EXTENSIONS` | array | `[]` | File extensions to block from uploads/downloads (comma-separated or JSON) |
| `WEBSSH2_SSH_SFTP_TIMEOUT` | number | `30000` (30s) | Operation timeout in milliseconds |
| `WEBSSH2_SSH_SFTP_BACKEND` | string | `sftp` | `sftp` (the SSH server's SFTP subsystem) or `shell` (`ls`, `cat` and `echo ~` over SSH exec, for devices without SFTP; no `mkdir` or delete) |

Downloads read at most 4 MiB ahead of the browser and a cancelled download
counts towards `WEBSSH2_SSH_SFTP_MAX_CONCURRENT_TRANSFERS` until its reads
have returned. On the `shell` backend, one command's output is capped at
8 MiB. See [Transfer and output limits](CONFIG-JSON.md#transfer-and-output-limits).

#### SFTP Configuration Examples

**Enable SFTP with size limit:**

```bash
# Enable SFTP with 50MB file size limit (SFTP is disabled by default)
WEBSSH2_SSH_SFTP_ENABLED=true
WEBSSH2_SSH_SFTP_MAX_FILE_SIZE=52428800
```

**Restricted SFTP for shared hosting:**

```bash
# Enable SFTP (disabled by default)
WEBSSH2_SSH_SFTP_ENABLED=true

# Restrict to home directory only
WEBSSH2_SSH_SFTP_ALLOWED_PATHS="~,/home"

# Block dangerous file extensions
WEBSSH2_SSH_SFTP_BLOCKED_EXTENSIONS=".exe,.sh,.bash,.py,.php,.pl"

# Rate limit transfers to 1MB/s
WEBSSH2_SSH_SFTP_TRANSFER_RATE_LIMIT_BYTES_PER_SEC=1048576
```

**High-performance SFTP for trusted environments:**

```bash
# Enable SFTP (disabled by default)
WEBSSH2_SSH_SFTP_ENABLED=true

# Larger file size limit (500MB)
WEBSSH2_SSH_SFTP_MAX_FILE_SIZE=524288000

# Larger chunks for faster transfers
WEBSSH2_SSH_SFTP_CHUNK_SIZE=65536

# Allow more concurrent transfers
WEBSSH2_SSH_SFTP_MAX_CONCURRENT_TRANSFERS=5

# No rate limiting
WEBSSH2_SSH_SFTP_TRANSFER_RATE_LIMIT_BYTES_PER_SEC=0
```

**Disable SFTP entirely (default):**

```bash
# SFTP is disabled by default, but you can explicitly disable it
WEBSSH2_SSH_SFTP_ENABLED=false
```

### Name Resolution Limits

Limits on resolving the host names of login targets (SSH and telnet). Names
are resolved with c-ares, off the thread pool; see SECURITY.md, "Name
resolution limits".

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_DNS_TIMEOUT_MS` | number | `10000` | Longest wait for one name, in ms (100-120000) |
| `WEBSSH2_DNS_ATTEMPT_TIMEOUT_MS` | number | `5000` | Timeout of one c-ares query attempt, in ms (100-60000) |
| `WEBSSH2_DNS_TRIES` | number | `2` | Query attempts per name server (1-10) |
| `WEBSSH2_DNS_MAX_PER_CLIENT` | number | `4` | c-ares queries one client (IPv4 address or IPv6 /64) runs at once; more wait in a queue |
| `WEBSSH2_DNS_MAX_IN_FLIGHT` | number | `64` | Names all clients together may resolve at once |
| `WEBSSH2_DNS_FALLBACK_MAX_IN_FLIGHT` | number | `2` | System resolver lookups at once (1-64), for short names, `localhost`, `/etc/hosts` names and names DNS does not know |

Short names (no dot), `localhost` and `/etc/hosts` names go through the
system resolver, 1 per client, waiting in a queue (128 in total, 32 per
client) when all `WEBSSH2_DNS_FALLBACK_MAX_IN_FLIGHT` slots are busy.
Names listed in `/etc/hosts` are answered from it first. c-ares lookups
over `WEBSSH2_DNS_MAX_PER_CLIENT` wait too (256 in total, 32 per client). For
heavy use, raise `UV_THREADPOOL_SIZE` together with it (the system resolver
gets at most half of that pool), for example `UV_THREADPOOL_SIZE=16` and
`WEBSSH2_DNS_FALLBACK_MAX_IN_FLIGHT=8`.

### Telnet Configuration

> **Security Warning:** Telnet transmits all data, including credentials, in **plain text**. Only use telnet on trusted networks or for legacy devices that do not support SSH.

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_TELNET_ENABLED` | boolean | `false` | Enable or disable telnet support. When disabled, `/telnet` routes return 404 |
| `WEBSSH2_TELNET_DEFAULT_PORT` | number | `23` | Default telnet port |
| `WEBSSH2_TELNET_TIMEOUT` | number | `30000` | Connection timeout in milliseconds |
| `WEBSSH2_TELNET_TERM` | string | `vt100` | Terminal type for TERMINAL-TYPE negotiation |
| `WEBSSH2_TELNET_AUTH_LOGIN_PROMPT` | string | `login:\s*$` | Regex pattern to detect login prompt |
| `WEBSSH2_TELNET_AUTH_PASSWORD_PROMPT` | string | `[Pp]assword:\s*$` | Regex pattern to detect password prompt |
| `WEBSSH2_TELNET_AUTH_FAILURE_PATTERN` | string | `Login incorrect\|Access denied\|Login failed` | Regex pattern to detect authentication failure |
| `WEBSSH2_TELNET_AUTH_EXPECT_TIMEOUT` | number | `10000` | Max time (ms) to wait for prompt matches before falling back to pass-through mode |
| `WEBSSH2_TELNET_ALLOWED_SUBNETS` | array | `[]` | Comma-separated CIDR ranges restricting which hosts can be connected to via telnet (e.g., `10.0.0.0/8,192.168.0.0/16`) |

#### Telnet Configuration Examples

**Enable telnet with defaults:**

```bash
# Enable telnet support (disabled by default)
WEBSSH2_TELNET_ENABLED=true
```

**Custom prompts for non-standard devices:**

```bash
# Enable telnet
WEBSSH2_TELNET_ENABLED=true

# Custom prompt patterns for network equipment
WEBSSH2_TELNET_AUTH_LOGIN_PROMPT="Username:\\s*$"
WEBSSH2_TELNET_AUTH_PASSWORD_PROMPT="Password:\\s*$"
WEBSSH2_TELNET_AUTH_FAILURE_PATTERN="Authentication failed|Bad password|Access denied"

# Longer timeout for slow devices
WEBSSH2_TELNET_AUTH_EXPECT_TIMEOUT=15000
```

**Docker with telnet enabled:**

```bash
docker run -d \
  -p 2222:2222 \
  -e WEBSSH2_TELNET_ENABLED=true \
  -e WEBSSH2_TELNET_DEFAULT_PORT=23 \
  -e WEBSSH2_TELNET_TERM=vt100 \
  webssh2:latest
```

**Disable telnet (default):**

```bash
# Telnet is disabled by default, but you can explicitly disable it
WEBSSH2_TELNET_ENABLED=false
```

See [CONFIG-JSON.md](./CONFIG-JSON.md) for `config.json` examples and additional details.

#### Authentication Allow List

`WEBSSH2_AUTH_ALLOWED` lets administrators enforce which SSH authentication methods can be used. Supported tokens are:

- `password`
- `keyboard-interactive`
- `publickey`

The list is evaluated in order and duplicates are removed automatically. Methods not included in the list are rejected before credentials are forwarded to the SSH server, and the UI exposes only the allowed choices. When the variable is unset, all three methods remain available (backward-compatible behaviour).

### SSH Subnet Restrictions

The `WEBSSH2_SSH_ALLOWED_SUBNETS` variable enables network access control by restricting SSH connections to specific IP subnets. When configured, only hosts within the specified subnets can be accessed.

#### Features

- **IPv4 Support**: Full CIDR notation (/0 to /32), exact IPs, and wildcards
- **IPv6 Support**: Full CIDR notation (/0 to /128) and exact IPs
- **Mixed Networks**: Configure both IPv4 and IPv6 subnets together
- **DNS Resolution**: Hostnames are resolved and validated against allowed subnets

#### Subnet Format Examples

```bash
# IPv4 CIDR notation
WEBSSH2_SSH_ALLOWED_SUBNETS="192.168.1.0/24,10.0.0.0/8"

# IPv6 CIDR notation
WEBSSH2_SSH_ALLOWED_SUBNETS="2001:db8::/32,fe80::/10"

# Mixed IPv4 and IPv6
WEBSSH2_SSH_ALLOWED_SUBNETS="127.0.0.0/8,::1/128"

# Exact IP addresses
WEBSSH2_SSH_ALLOWED_SUBNETS="192.168.1.100,2001:db8::1"

# IPv4 wildcards (IPv4 only)
WEBSSH2_SSH_ALLOWED_SUBNETS="192.168.*.*,10.0.1.*"

# Complex example with all formats
WEBSSH2_SSH_ALLOWED_SUBNETS="10.0.0.0/8,192.168.1.100,172.16.*.*,::1/128,2001:db8::/32"
```

#### Common Use Cases

```bash
# Allow only localhost connections (IPv4 and IPv6)
WEBSSH2_SSH_ALLOWED_SUBNETS="127.0.0.0/8,::1/128"

# Allow only private networks (RFC 1918 + RFC 4193)
WEBSSH2_SSH_ALLOWED_SUBNETS="10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7"

# Allow specific office network
WEBSSH2_SSH_ALLOWED_SUBNETS="203.0.113.0/24,2001:db8:1234::/48"
```

#### Important Notes

- When no subnets are specified, all connections are allowed (default behavior)
- Each entry must parse: an IPv4 base has four octets (`172.30.1.0/24`, not `172.30.1/24`) and the prefix is a whole number in range. An entry that does not parse is dropped with an `allowed_subnets_config_invalid` warning at startup; if none is valid, every target is refused until the list is fixed
- `0.0.0.0/0` allows every IPv4 address and `::/0` every IPv6 address, which is the same as no restriction for that family; the server logs a `security_posture` warning for it
- Hostnames are resolved to IP addresses once, before validation, and the server connects to the address it checked, not to the name. The name is still what host-key verification, logs and the client show
- If a hostname resolves to multiple IPs, the server connects to the first allowed one in the resolver's order; the disallowed ones are never used. If none is allowed, the connection is refused
- An IPv4-mapped IPv6 address (`::ffff:10.0.0.1`) is checked, and connected to, as its IPv4 address. Write IPv4 rules for these hosts (`10.0.0.0/8`); a `::ffff:` rule (`::ffff:a00:0/104`) no longer matches them, so such a host is refused until the rule is rewritten
- Connection is blocked before SSH authentication if host is not in allowed subnets

### SSH Algorithms

You can configure SSH algorithms in two ways:

#### Option 1: Algorithm Preset (Recommended)

| Variable | Values | Description |
|----------|--------|-------------|
| `WEBSSH2_SSH_ALGORITHMS_PRESET` | `modern`, `legacy`, `strict`, `cnsa1`, `strongest-first` | Use predefined algorithm sets |

The preset can also be set in `config.json` as `ssh.algorithms.preset` (see
[CONFIG-JSON.md](./CONFIG-JSON.md#ssh-algorithm-presets-sshalgorithmspreset)).
With no preset set, the default algorithm lists apply (see
[Default algorithm lists](./CONFIG-JSON.md#default-algorithm-lists)).
An unknown preset name logs an `algorithm_preset_config_invalid` warning and
is ignored; the server still starts.

**Preset Details:**

- **`modern`**: Strong algorithms for contemporary systems
- **`legacy`**: Compatible with older SSH implementations
- **`strict`**: A minimal set: P-256 ECDH and ECDSA, AES-256-GCM and
  HMAC-SHA-256. It is not strict in CNSA terms (CNSA 1.0 requires P-384);
  use `cnsa1` for that.
- **`cnsa1`**: CNSA 1.0 algorithms only (NSA advisory PP-26-4956, Appendix
  Table II):
  - kex: `ecdh-sha2-nistp384`, `diffie-hellman-group16-sha512`,
    `diffie-hellman-group18-sha512` (3072-bit minimum, so no group14)
  - cipher: `aes256-gcm@openssh.com`, `aes256-ctr`
  - hmac: `hmac-sha2-512-etm@openssh.com`, `hmac-sha2-512`
  - serverHostKey: `ecdsa-sha2-nistp384`, `rsa-sha2-512`
  - compress: `none`

  A server that offers none of these in a category fails to connect, by
  design.
- **`strongest-first`**: the default key exchange, cipher, MAC and
  compression lists (already ordered strongest first), with the host key
  list ordered strongest first too: P-384 ECDSA and `rsa-sha2-512` ahead of
  the rest, `ssh-rsa` last. That host-key order is its only difference from
  the default. A server with several host keys may present a different one
  than under the default (for example, RSA instead of Ed25519). Host key
  verification decides per host: for a host in the server store the gateway
  prefers the stored key types, so this only matters for keys in the
  browser store, where a key of another type than the stored one is
  refused as a mismatch.

#### Option 2: Individual Algorithm Arrays

| Variable | Type | Description |
|----------|------|-------------|
| `WEBSSH2_SSH_ALGORITHMS_CIPHER` | array | Encryption algorithms |
| `WEBSSH2_SSH_ALGORITHMS_KEX` | array | Key exchange algorithms |
| `WEBSSH2_SSH_ALGORITHMS_HMAC` | array | MAC algorithms |
| `WEBSSH2_SSH_ALGORITHMS_COMPRESS` | array | Compression algorithms |
| `WEBSSH2_SSH_ALGORITHMS_SERVER_HOST_KEY` | array | Server host key algorithms |

#### Algorithm Precedence

**Individual algorithm settings override preset values.** When both a preset and individual algorithm variables are specified, the preset is applied first as a baseline, then individual settings override specific algorithm types.

The same rule applies in `config.json`: a per-category list set beside
`ssh.algorithms.preset` overrides that category of the preset. Between the
two sources, environment variables win as usual: an environment preset
replaces all five lists from `config.json`, and an individual environment
variable replaces its one category, whichever source set the preset.

This allows you to extend presets with additional algorithms for legacy compatibility:

```bash
# Use modern preset as baseline, but add hmac-sha1 for legacy server support
WEBSSH2_SSH_ALGORITHMS_PRESET=modern
WEBSSH2_SSH_ALGORITHMS_HMAC="hmac-sha1,hmac-sha2-256,hmac-sha2-512"

# Result: Modern preset algorithms are used, except HMAC which uses your custom list
```

#### Algorithm Examples

**Using preset (recommended):**

```bash
# Simple modern security profile
WEBSSH2_SSH_ALGORITHMS_PRESET=modern
```

**Using individual arrays only:**

```bash
# Full manual configuration (no preset)
WEBSSH2_SSH_ALGORITHMS_CIPHER="aes256-gcm@openssh.com,aes128-gcm@openssh.com"
WEBSSH2_SSH_ALGORITHMS_KEX="ecdh-sha2-nistp256,ecdh-sha2-nistp384"
WEBSSH2_SSH_ALGORITHMS_HMAC="hmac-sha2-256,hmac-sha2-512"
WEBSSH2_SSH_ALGORITHMS_COMPRESS="none,zlib@openssh.com"
WEBSSH2_SSH_ALGORITHMS_SERVER_HOST_KEY="ecdsa-sha2-nistp256,ssh-rsa"
```

**Extending preset with legacy compatibility:**

```bash
# Government/legacy server requiring hmac-sha1 alongside modern algorithms
WEBSSH2_SSH_ALGORITHMS_PRESET=modern
WEBSSH2_SSH_ALGORITHMS_HMAC="hmac-sha1,hmac-sha2-256,hmac-sha2-512"

# FIPS environment with custom host keys
WEBSSH2_SSH_ALGORITHMS_PRESET=strict
WEBSSH2_SSH_ALGORITHMS_SERVER_HOST_KEY="rsa-sha2-256,rsa-sha2-512"
```

### SSH Algorithm Audit

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `WEBSSH2_SSH_ALGORITHM_AUDIT` | boolean | `false` | Log an `ssh_algorithms_negotiated` event on each SSH handshake |
| `WEBSSH2_SSH_ALGORITHM_AUDIT_PROFILE` | string | unset | Check the negotiated algorithms against a preset (`cnsa1`, `modern`, `strict`, `legacy`, `strongest-first`) or a JSON object of lists; a set outside it logs at `warn` |

```bash
WEBSSH2_SSH_ALGORITHM_AUDIT=true
WEBSSH2_SSH_ALGORITHM_AUDIT_PROFILE=cnsa1
# or explicit lists, as JSON (categories: kex, serverHostKey, cipher, mac)
WEBSSH2_SSH_ALGORITHM_AUDIT_PROFILE='{"kex":["ecdh-sha2-nistp384"],"cipher":["aes256-gcm@openssh.com"]}'
```

These override `ssh.algorithmAudit.enabled` and `ssh.algorithmAudit.profile`
in `config.json` (see
[CONFIG-JSON.md](./CONFIG-JSON.md#ssh-algorithm-audit-sshalgorithmaudit) for
the event and the profile rules). The profile only logs; it never refuses a
connection. An invalid value logs an `algorithm_audit_config_invalid` warning
and leaves the audit off.

### SSH Stream Backpressure and Output Limits

Prevent out-of-memory (OOM) crashes from high-volume SSH output.

WebSSH2 includes built-in protection against resource exhaustion when SSH commands or shell sessions generate large amounts of data. This prevents scenarios where commands like `cat /dev/urandom | base64` or processing very large files could crash the Node.js process.

#### Configuration Variables

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_SSH_MAX_EXEC_OUTPUT_BYTES` | number | `10485760` (10MB) | Maximum output size for exec commands before truncation |
| `WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC` | number | `0` (unlimited) | Rate limit for shell output streams (bytes/second) |
| `WEBSSH2_SSH_SOCKET_HIGH_WATER_MARK` | number | `16384` (16KB) | Socket.IO buffer threshold for backpressure |
| `WEBSSH2_SSH_MAX_QUEUED_INPUT_BYTES` | number | `4194304` (4MB) | Terminal input queued towards a peer that is not reading |
| `WEBSSH2_SSH_MAX_CONCURRENT_EXECS` | number | `4` | `exec` requests one socket may run at once |
| `WEBSSH2_SSH_MAX_TOTAL_EXEC_OUTPUT_BYTES` | number | `134217728` (128MB) | Process-wide exec, shell-backend and SFTP read-ahead output |
| `WEBSSH2_SSH_MAX_TOTAL_QUEUED_INPUT_BYTES` | number | `67108864` (64MB) | Process-wide queued terminal input |
| `WEBSSH2_SSH_MAX_TOTAL_QUEUED_OUTPUT_BYTES` | number | `134217728` (128MB) | Process-wide output queued for browsers |
| `WEBSSH2_SSH_MEMORY_HIGH_WATER_PERCENT` | number | `70` | Memory backstop: refuse new work and shed above this percent of the ceiling |
| `WEBSSH2_SSH_MEMORY_LOW_WATER_PERCENT` | number | `55` | Memory backstop: stop shedding below this percent |
| `WEBSSH2_SSH_MAX_SOCKETS_PER_CLIENT` | number | `32` | Open Socket.IO connections one client address (IPv6 /64) may hold |
| `WEBSSH2_SSH_MAX_TOTAL_SOCKETS` | number | `2000` | Open Socket.IO connections the gateway holds at most |
| `WEBSSH2_SSH_MAX_SESSIONS` | number | `0` (derived) | Logged-in sessions at once; `0` derives it from the memory limit (153 with 1 GiB) |
| `WEBSSH2_SSH_MAX_SESSIONS_PER_CLIENT` | number | `0` (derived) | Logged-in sessions one client address may hold; `0` is max(8, ceil(maxSessions / 8)) (20 with 1 GiB) |
| `WEBSSH2_SSH_SESSION_RESERVE_BYTES` | number | `4194304` (4 MiB) | What one session is assumed to hold at worst, for the derived `maxSessions` |
| `WEBSSH2_SSH_MAX_PRE_LOGIN_SOCKETS` | number | `0` (derived) | Socket.IO connections that have not logged in, at most; `0` derives it from the memory limit (512 with 1 GiB) |
| `WEBSSH2_SSH_MAX_PRE_LOGIN_MESSAGE_BYTES` | number | `131072` (128 KiB) | Largest Socket.IO message before login; past it the connection is closed (1 MB applies after login) |

#### How It Works

**Exec Command Limits**: When using the Socket.IO `exec` event to run commands, output is buffered in memory. If output exceeds `maxExecOutputBytes`, it's truncated with a `[OUTPUT TRUNCATED: Exceeded maximum output size]` message.

**Shell Rate Limiting**: When `outputRateLimitBytesPerSec` is non-zero, the SSH stream is throttled to prevent overwhelming the WebSocket connection. The stream automatically pauses and resumes to maintain the configured rate.

**Backpressure Control**: When the output queued for one browser exceeds `socketHighWaterMark`, the SSH or telnet stream pauses until the queue falls below a quarter of it. This applies to every Socket.IO transport: on WebSocket the queue is the socket's send buffer, on HTTP long-polling it is the output the browser has not fetched yet. Output that cannot be measured counts as a full queue. While an SSH shell is paused, the gateway buffers at most what is left of the channel's 2 MiB window plus 64 KiB; an SSH server that sends past the window is disconnected. Output in tiny SSH packets is merged into blocks of up to 16 KiB as it arrives, so it costs about its bytes.

**Per-socket limits**: Each Socket.IO connection also has these bounds, with defaults well above normal use:

- Terminal input waiting for the SSH or telnet peer to read it is capped at `maxQueuedInputBytes`. The count covers the shell stream's queue, the connection's TCP socket queue (and, for SSH, packets held back while a key exchange runs) and input the gateway has merged while those drain, so a peer that stops reading is caught however its window is set. While the peer has a backlog, new input is merged into one buffer instead of being queued event by event. A single `data` payload over 1 MB is refused. A socket that passes either limit gets an `ssherror` and is disconnected.
- At most `maxConcurrentExecs` `exec` requests run at once. An exec holds its slot until its output has left the server.
- One login runs at a time. A new `authenticate` on a socket that already has a connection closes that connection first (this is how re-authentication works), so a socket never holds more than one.
- `terminal` opens one shell per connection; a repeated `terminal` is ignored.
- Resizes reach the SSH or telnet peer at most once every 50 ms; the last size of a burst is always applied.

**Unfetched output**: a client that leaves more than 4,096 packets unfetched (long-polling) or more than 32 MB unread (WebSocket) is disconnected when it sends its next request, so requests cannot pile up replies it never takes. A socket disconnected for any limit has its queued output dropped at once.

**Session limit** (on by default; see the upgrade note in [CONFIG-JSON](CONFIG-JSON.md)): a login that succeeded takes one of `maxSessions` slots until its socket disconnects, and one client address holds at most `maxSessionsPerClient` (resolved and exempted like `maxSocketsPerClient`); past either, logins get "Server busy: session limit reached". No session is closed to make room. With `maxSessions` at `0` the number is 60 % of the memory limit (the container's cgroup limit, else the machine's memory) divided by `sessionReserveBytes` (4 MiB): 76 with 512 MiB, 153 with 1 GiB, 307 with 2 GiB, 614 with 4 GiB. See [CONFIG-JSON](CONFIG-JSON.md).

**Connection limits**: a client address (resolved with `http.trustProxy`; IPv6 by /64) may hold at most `maxSocketsPerClient` (32) open Socket.IO connections and the gateway at most `maxTotalSockets` (2000); a handshake past either gets HTTP 403 before a connection exists. Behind a reverse proxy, set `WEBSSH2_HTTP_TRUST_PROXY`: until it is set, the per-address limit is not applied to a loopback, private, ULA or link-local peer (most likely the proxy), only the total, and one `security_posture` warning is logged. Until a connection has logged in, one Socket.IO message may be at most `maxPreLoginMessageBytes` (128 KiB); a longer one closes it. At most `maxPreLoginSockets` connections that have not logged in are open at once (512 with 1 GiB); a new one past that closes the oldest that has not logged in, and one that sends nothing for 45 s is closed. One message may arrive in at most 256 TCP reads before login and 2,048 after, and on WebSocket in at most 128 fragments before login and 16,384 after. See [CONFIG-JSON](CONFIG-JSON.md).

**Memory backstop**: the gateway samples its memory about every 250 ms against the V8 heap limit and the cgroup memory limit. Above `memoryHighWaterPercent` (70) it refuses new sockets and logins and sheds the sockets holding the most, until below `memoryLowWaterPercent` (55); with nothing left to shed it forces a full garbage collection at most every 10 s (`node --expose-gc`, as the Docker image and `npm start` run it, or `NODE_OPTIONS=--expose-gc`). See [CONFIG-JSON](CONFIG-JSON.md).

**Process-wide limits**: per-socket limits multiply with the number of sockets, so three totals also apply across the whole gateway: `maxTotalExecOutputBytes` (exec output, shell-backend command output and SFTP download read-ahead held in the gateway), `maxTotalQueuedInputBytes` (terminal input waiting for peers) and `maxTotalQueuedOutputBytes` (output waiting for browsers). When one is reached, room is made first from the requester's own other holders, then from clients holding more in total than the requester would: their holders are stopped or disconnected, largest client first. Holders are weighed by client address (an IPv6 /64), so many small holders of one client count together. When that is not enough, the new request is refused.

#### Usage Examples

**Production environment with OOM protection:**

```bash
# Enable 1MB/s rate limiting to prevent crashes
WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC=1048576
WEBSSH2_SSH_MAX_EXEC_OUTPUT_BYTES=10485760
WEBSSH2_SSH_SOCKET_HIGH_WATER_MARK=16384
```

**High-throughput trusted environment:**

```bash
# Allow larger buffers and higher throughput
WEBSSH2_SSH_MAX_EXEC_OUTPUT_BYTES=52428800          # 50MB
WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC=5242880 # 5MB/s
WEBSSH2_SSH_SOCKET_HIGH_WATER_MARK=65536            # 64KB
```

**Restricted/untrusted environment:**

```bash
# Strict limits for resource-constrained or multi-tenant deployments
WEBSSH2_SSH_MAX_EXEC_OUTPUT_BYTES=1048576           # 1MB
WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC=262144  # 256KB/s
WEBSSH2_SSH_SOCKET_HIGH_WATER_MARK=8192             # 8KB
```

**Development (unlimited):**

```bash
# No rate limiting (default behavior)
WEBSSH2_SSH_OUTPUT_RATE_LIMIT_BYTES_PER_SEC=0
```

#### Testing

Test the protection with high-volume commands:

```bash
# Small test (should work fine)
cat /dev/urandom | base64 | head -c 10M

# Large test (will be rate-limited if configured)
cat /dev/urandom | base64 | head -c 100M

# Infinite stream (will be throttled indefinitely)
cat /dev/urandom | base64
```

With rate limiting enabled, you'll see gradual output instead of rapid data flood, and the Node.js process will remain stable.

#### Performance Impact

- **Rate limiting disabled** (`0`): No performance impact, maximum throughput
- **Rate limiting enabled**: Slight CPU overhead for throttling logic, but prevents memory exhaustion
- **Recommended for production**: Enable rate limiting at 1-5 MB/s depending on use case

See [CONFIG-JSON.md](./CONFIG-JSON.md) for `config.json` examples and additional details.

### Web Interface

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_HEADER_TEXT` | string | `null` | Header text in web interface |
| `WEBSSH2_HEADER_BACKGROUND` | string | `green` | Header background color |

### Logging

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_LOGGING_LEVEL` | string | `info` | Global minimum log level (`debug`, `info`, `warn`, `error`) |
| `WEBSSH2_LOGGING_STDOUT_ENABLED` | boolean | `true` | Enables stdout transport when `true` |
| `WEBSSH2_LOGGING_STDOUT_MIN_LEVEL` | string | `info` | Per-transport minimum level for stdout delivery |
| `WEBSSH2_LOGGING_SYSLOG_ENABLED` | boolean | `false` | Enables RFC 5424/TLS syslog forwarding |
| `WEBSSH2_LOGGING_SYSLOG_HOST` | string | `null` | Syslog collector hostname or IP |
| `WEBSSH2_LOGGING_SYSLOG_PORT` | number | `6514` | Syslog collector port (TLS default) |
| `WEBSSH2_LOGGING_SYSLOG_APP_NAME` | string | `webssh2` | Syslog `APP-NAME` field |
| `WEBSSH2_LOGGING_SYSLOG_ENTERPRISE_ID` | number | `32473` | Enterprise ID for structured data (`webssh2@<ID>`) |
| `WEBSSH2_LOGGING_SYSLOG_TLS_ENABLED` | boolean | `true` | Enables TLS transport as per RFC 5425 |
| `WEBSSH2_LOGGING_SYSLOG_TLS_CA_FILE` | string | `null` | Path to CA bundle when TLS is enabled |
| `WEBSSH2_LOGGING_SYSLOG_TLS_CERT_FILE` | string | `null` | Path to client certificate for mutual TLS |
| `WEBSSH2_LOGGING_SYSLOG_TLS_KEY_FILE` | string | `null` | Path to private key paired with client cert |
| `WEBSSH2_LOGGING_SYSLOG_TLS_REJECT_UNAUTHORIZED` | boolean | `true` | Reject syslog server certificates failing validation |
| `WEBSSH2_LOGGING_SYSLOG_BUFFER_SIZE` | number | `1000` | Maximum in-memory message backlog before drop |
| `WEBSSH2_LOGGING_SYSLOG_FLUSH_INTERVAL_MS` | number | `1000` | Flush cadence for buffered syslog messages |
| `WEBSSH2_LOGGING_SYSLOG_INCLUDE_JSON` | boolean | `false` | Attach JSON payload after syslog structured data |
| `WEBSSH2_LOGGING_SAMPLING_DEFAULT_RATE` | number | `1` | Default probability (0-1) for emitting sampled events |
| `WEBSSH2_LOGGING_SAMPLING_RULES` | string | `null` | JSON array of sampling overrides (`[{"target":"*","sampleRate":0.25}]`) |
| `WEBSSH2_LOGGING_RATE_LIMIT_RULES` | string | `null` | JSON describing token-bucket rules (`[{"target":"ssh_command","limit":5,"intervalMs":1000,"burst":5}]`) |

> **Note:** Wrap complex JSON values (such as `WEBSSH2_LOGGING_RATE_LIMIT_RULES` or `WEBSSH2_LOGGING_SAMPLING_RULES`) in single quotes to prevent shell interpolation. Sampling rules can be supplied via `config.json` for richer targeting (per-event overrides).

## Quick Start Examples

Set common settings using environment variables (preferred):

```bash
# Listen on port 2222 and allow all origins during development
WEBSSH2_LISTEN_PORT=2222 \
WEBSSH2_HTTP_ORIGINS="*:*" \

# Default SSH target
WEBSSH2_SSH_HOST=ssh.example.com \
WEBSSH2_SSH_PORT=22 \
WEBSSH2_SSH_TERM=xterm-256color \

# UI header
WEBSSH2_HEADER_TEXT="WebSSH2" \
WEBSSH2_HEADER_BACKGROUND=green \

# Behavior options
WEBSSH2_OPTIONS_ALLOW_RECONNECT=true \
WEBSSH2_OPTIONS_ALLOW_REAUTH=true \
WEBSSH2_OPTIONS_ALLOW_REPLAY=true \

# Security: algorithms preset
WEBSSH2_SSH_ALGORITHMS_PRESET=modern
```

Examples with Docker (inline `-e` flags):

```bash
docker run --name webssh2 --rm -it \
  -p 2222:2222 \
  -e WEBSSH2_LISTEN_PORT=2222 \
  -e WEBSSH2_HTTP_ORIGINS="*:*" \
  -e WEBSSH2_SSH_HOST=ssh.example.com \
  -e WEBSSH2_SSH_PORT=22 \
  -e WEBSSH2_HEADER_TEXT="WebSSH2" \
  -e WEBSSH2_SSH_ALGORITHMS_PRESET=modern \
  webssh2
```

### Application Options

> [!IMPORTANT]
> **Upgrading: credential replay is now off by default.** Releases after 6.3.0
> set `WEBSSH2_OPTIONS_ALLOW_REPLAY` to `false` (it was `true`). Credential
> replay types the user's SSH password into the terminal. If your users rely
> on the **Credentials** menu item, for example SSO or PUA setups such as
> BIG-IP APM WebSSO that post an ephemeral per-user password and replay it for
> `sudo` or step-up prompts, set `WEBSSH2_OPTIONS_ALLOW_REPLAY=true`. Replay
> still never sends the server-configured `WEBSSH2_USER_PASSWORD`.

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_OPTIONS_CHALLENGE_BUTTON` | boolean | `true` | Show challenge button |
| `WEBSSH2_OPTIONS_AUTO_LOG` | boolean | `false` | Enable automatic logging |
| `WEBSSH2_OPTIONS_ALLOW_REAUTH` | boolean | `true` | Allow reauthentication |
| `WEBSSH2_OPTIONS_ALLOW_RECONNECT` | boolean | `true` | Allow reconnection |
| `WEBSSH2_OPTIONS_ALLOW_REPLAY` | boolean | `false` | Credential replay: the client's **Credentials** menu item makes the server type the session's stored SSH password into the terminal. It only replays a password the user typed for the current connection (login form, their own `POST` or Basic Auth), never the server-configured `WEBSSH2_USER_PASSWORD`, also when the SSO middleware fills it in; those requests are refused with a `credential_replay_refused` warning. See [CONFIG-JSON.md](./CONFIG-JSON.md#credential-replay-optionsallowreplay) |
| `WEBSSH2_OPTIONS_REPLAY_CRLF` | boolean | `false` | Send CRLF for credential replay (default is LF) |
| `WEBSSH2_OPTIONS_TRANSPORT` | string | (unset) | Socket.IO transports in order of preference as comma-separated string (e.g., `websocket,polling` or `polling,websocket`). Valid values: `websocket`, `polling`. Order is significant. Unrecognized values are ignored; if none remain valid, a warning is logged and the setting stays unset — client defaults to websocket-first when unset. Supported by the bundled client (a custom client from the former `webssh2_client` package needs 5.3.0 or newer). Use for WebSocket-blocking proxies/load balancers |
| `WEBSSH2_OPTIONS_CONNECTION_INFO` | boolean | `false` | Show the negotiated SSH key exchange, host key and cipher in the client's status bar, tagged post-quantum, CNSA 1.0 or classical. Accepts `true`, `1`, `false` or `0`; any other value logs a `connection_info_config_invalid` warning and falls back to `false`. See [CONFIG-JSON.md](./CONFIG-JSON.md#connection-info-optionsconnectioninfo) |
| `WEBSSH2_TERMINAL_SHIFT_ENTER_NEWLINE` | boolean | `false` | Remap Shift+Enter to ESC+CR (newline in Claude Code-style TUIs). Accepts `true`, `1`, `false` or `0`; any other value logs a warning and falls back to `false` |

#### Example: SSO / PUA with ephemeral credentials

An SSO gateway (for example BIG-IP APM WebSSO) posts each user's own,
short-lived password; turn replay on so users can answer `sudo` or step-up
prompts with it. Leave `WEBSSH2_USER_PASSWORD` unset.

```bash
WEBSSH2_SSH_HOST=ssh.example.com
WEBSSH2_SSO_ENABLED=true
WEBSSH2_SSO_CSRF_PROTECTION=true
WEBSSH2_SSO_TRUSTED_PROXIES=10.0.0.5
WEBSSH2_OPTIONS_ALLOW_REPLAY=true
```

See [CONFIG-JSON.md](./CONFIG-JSON.md#credential-replay-optionsallowreplay).

### Terminal Theming (`options.theming`)

WebSSH2 ships an opt-in terminal theming system. Defaults preserve the previous (non-themed) appearance on upgrade. See [features/THEMING.md](../features/THEMING.md) for the operator guide and [CONFIG-JSON.md](./CONFIG-JSON.md#terminal-theming-optionstheming) for the full schema.

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `WEBSSH2_THEMING_ENABLED` | boolean | `false` | Master switch for terminal theming |
| `WEBSSH2_THEMING_ALLOW_CUSTOM` | boolean | `true` | Show the JSON paste textarea in the settings modal |
| `WEBSSH2_THEMING_THEMES` | csv | (all built-ins) | Comma-separated allowlist of built-in theme names. Names that fail the name regex are silently filtered out. |
| `WEBSSH2_THEMING_ADDITIONAL_THEMES` | base64 JSON | `[]` | Base64-encoded JSON array of operator-defined themes. Decoded payload must be ≤ 64 KiB. |
| `WEBSSH2_THEMING_DEFAULT_THEME` | string | `Default` | Initial picker value. Falls back to `Default` if the value fails the name regex. |
| `WEBSSH2_THEMING_HEADER_BACKGROUND` | enum | `independent` | One of `independent`, `followTerminal`, `locked`. Invalid values are ignored. |

#### Built-in Theme Names

`WEBSSH2_THEMING_THEMES` accepts these names (case-sensitive, comma-separated):

```text
Default, Dracula, Nord, Solarized Dark, One Dark, Monokai,
Gruvbox Dark, Tokyo Night, Catppuccin Mocha
```

(Solarized Light is not shipped because it fails WCAG AA contrast at 4.13:1.)

#### Theming Configuration Examples

**Enable theming with all built-ins and custom paste enabled:**

```bash
WEBSSH2_THEMING_ENABLED=true
```

**Restrict to a curated subset and disable custom paste:**

```bash
WEBSSH2_THEMING_ENABLED=true
WEBSSH2_THEMING_ALLOW_CUSTOM=false
WEBSSH2_THEMING_THEMES="Default,Dracula,Tokyo Night"
WEBSSH2_THEMING_DEFAULT_THEME="Tokyo Night"
WEBSSH2_THEMING_HEADER_BACKGROUND=followTerminal
```

#### Encoding `WEBSSH2_THEMING_ADDITIONAL_THEMES`

The variable holds a base64-encoded JSON array. Each array entry is an
operator-defined theme of the shape `{ name, colors, license?, source? }`.
See [features/THEMING.md](../features/THEMING.md) for the full validator
rules.

**Source JSON** (one branded theme):

```json
[
  {
    "name": "Acme Corp",
    "license": "Proprietary - Acme Corp",
    "source": "https://internal.acme.example/themes/acme-corp",
    "colors": {
      "background": "#0b1220",
      "foreground": "#e6edf3",
      "cursor": "#58a6ff"
    }
  }
]
```

**Encode with `printf` and `base64`:**

```bash
printf '[{"name":"Acme Corp","license":"Proprietary - Acme Corp","source":"https://internal.acme.example/themes/acme-corp","colors":{"background":"#0b1220","foreground":"#e6edf3","cursor":"#58a6ff"}}]' \
  | base64
```

On GNU coreutils, pass `-w 0` (or pipe through `tr -d '\n'`) so the
output is a single line:

```bash
printf '...' | base64 -w 0
```

**Resulting base64** (no line wrapping):

```text
W3sibmFtZSI6IkFjbWUgQ29ycCIsImxpY2Vuc2UiOiJQcm9wcmlldGFyeSAtIEFjbWUgQ29ycCIsInNvdXJjZSI6Imh0dHBzOi8vaW50ZXJuYWwuYWNtZS5leGFtcGxlL3RoZW1lcy9hY21lLWNvcnAiLCJjb2xvcnMiOnsiYmFja2dyb3VuZCI6IiMwYjEyMjAiLCJmb3JlZ3JvdW5kIjoiI2U2ZWRmMyIsImN1cnNvciI6IiM1OGE2ZmYifX1d
```

**Apply it:**

```bash
WEBSSH2_THEMING_ENABLED=true
WEBSSH2_THEMING_ADDITIONAL_THEMES="W3sibmFtZSI6IkFjbWUgQ29ycCIsImxpY2Vuc2UiOiJQcm9wcmlldGFyeSAtIEFjbWUgQ29ycCIsInNvdXJjZSI6Imh0dHBzOi8vaW50ZXJuYWwuYWNtZS5leGFtcGxlL3RoZW1lcy9hY21lLWNvcnAiLCJjb2xvcnMiOnsiYmFja2dyb3VuZCI6IiMwYjEyMjAiLCJmb3JlZ3JvdW5kIjoiI2U2ZWRmMyIsImN1cnNvciI6IiM1OGE2ZmYifX1d"
WEBSSH2_THEMING_DEFAULT_THEME="Acme Corp"
```

> **Note:** Malformed values for `WEBSSH2_THEMING_ADDITIONAL_THEMES`
> (invalid base64, oversized payload, non-array JSON, individual entry
> validation failure) cause the whole `additionalThemes` field to fall
> back to `[]`. Other theming env vars are unaffected. Compare the
> array length you supplied against `additionalThemesCount` in the
> startup log to confirm how many entries actually loaded.

### Session Management

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_SESSION_SECRET` | string | auto-generated | Session encryption secret |
| `WEBSSH2_SESSION_NAME` | string | `webssh2.sid` | Session cookie name. A name starting with `__Host-` (such as `__Host-webssh2.sid`) makes the cookie host-only and always `Secure`; it needs HTTPS through a proxy listed in `WEBSSH2_HTTP_TRUST_PROXY` (see SECURITY.md, "Session cookie") |

#### Session store limits

The built-in session store is in memory and bounded. A session is only
stored when a request writes something worth keeping: credentials (POST,
Basic Auth or server-configured), env vars sent with credentials, or a flag
the socket sets. A request that carries only page options (`header`,
`headerBackground` and the like) is rendered without creating a session;
the override applies to that page only (ADR 0007).

Stored sessions sit in one of two pools:

- **Established:** an SSH login has succeeded with the session. These keep
  the cookie lifetime (`session.sessionTimeout`, 24 hours by default).
- **Provisional:** everything else, such as credentials that were posted
  but not yet used. These expire after 10 minutes (or the cookie lifetime
  if shorter) and are evicted among themselves, so they can never push out
  an established session.

| Limit | Value |
| --- | --- |
| Established sessions | 10,000, or 64 MiB in total |
| Established sessions per client address | 1,000, or 8 MiB in total |
| Established sessions per network (IPv4 /24, IPv6 /48) | 2,000, or 16 MiB in total |
| Provisional sessions | 1,000, or 16 MiB in total |
| Provisional lifetime | 10 minutes |
| Largest stored session | 128 KiB serialised; a larger session is not stored |

An established session records the client address that logged in with it
(resolved with `http.trustProxy`, as in the logs; an IPv6 address counts
by its /64, since one host is routinely given a whole /64). Its network (the IPv4 /24 or IPv6 /48) has a share as well, so a
block of addresses counts together. A client or network past its share
loses its own least recently saved session, so one client logging in many
times, for example to an SSH server of its own, cannot push out anyone
else's. Behind a reverse proxy, set `http.trustProxy` so each visitor is
counted by its own address; otherwise every visitor shares the proxy's
share of 1,000.

When a pool is full, its least recently saved session is dropped. These
limits are constants (`SESSION_STORE_LIMITS` in `app/constants/core.ts`),
not configuration.

> **Deprecated alias:** `WEBSSH_SESSION_SECRET` (without the `2`) is the
> legacy pre-2.0 name for `WEBSSH2_SESSION_SECRET`. It is still honored
> when `WEBSSH2_SESSION_SECRET` is not set, but logs an
> `env_var_deprecated` warning at startup. Rename it to
> `WEBSSH2_SESSION_SECRET`; support for the old name will be removed in
> a future release.
>
> **Note:** If no session secret is configured (neither
> `WEBSSH2_SESSION_SECRET` nor `session.secret` in `config.json`), a
> random secret is generated at startup and a
> `session_secret_generated` warning is logged. Sessions will not
> survive restarts and will not be shared across replicas. Always set
> `WEBSSH2_SESSION_SECRET` in production.

### SSO Configuration (Single Sign-On)

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `WEBSSH2_SSO_ENABLED` | boolean | `false` | Enable SSO POST authentication |
| `WEBSSH2_SSO_CSRF_PROTECTION` | boolean | `false` | With SSO enabled, run the credential POST origin check even when `WEBSSH2_HTTP_ALLOWED_POST_ORIGINS` is empty (same-origin POSTs only) |
| `WEBSSH2_SSO_TRUSTED_PROXIES` | array | `[]` | IP addresses of trusted reverse proxies (comma-separated or JSON). Each entry must equal the proxy's connecting address exactly; CIDR ranges are not supported |

The SSO header names are fixed (`x-apm-username`, `x-apm-password`,
`x-apm-session`), and only their presence is checked; see
[SSO request headers](../features/SSO.md#sso-request-headers).
`WEBSSH2_SSO_HEADER_USERNAME`, `WEBSSH2_SSO_HEADER_PASSWORD` and
`WEBSSH2_SSO_HEADER_SESSION` are accepted for compatibility but have no
effect.

#### SSO Example

```bash
# Enable SSO POST authentication behind a reverse proxy
WEBSSH2_SSO_ENABLED=true
WEBSSH2_SSO_CSRF_PROTECTION=true
WEBSSH2_SSO_TRUSTED_PROXIES="10.0.0.5,10.0.0.6"
```

#### SSO Security Notes

- **Trusted Proxies**: Only configure trusted proxy IPs. Requests whose connecting address equals an entry exactly skip the CSRF origin check; CIDR ranges match nothing.
- **CSRF Protection**: Keep enabled unless your reverse proxy handles CSRF protection. It checks the browser's `Origin` / `Sec-Fetch-Site` headers; add any portal that posts credentials from another site to `WEBSSH2_HTTP_ALLOWED_POST_ORIGINS`. Requests from trusted proxies or with the SSO username or session header skip the check.
- **Header Security**: Ensure your reverse proxy strips incoming `x-apm-*` headers from client requests: with SSO enabled, a request from any address that carries `x-apm-username` or `x-apm-session` skips the CSRF origin check.

## Data Type Formats

### Boolean Values

Use `true`/`false`, `1`/`0`, `yes`/`no` or `on`/`off`, in any case. Any other value is ignored: the server logs an `env_boolean_invalid` warning naming the variable and keeps the value from `config.json` or the default, so a typo never turns a setting such as `WEBSSH2_LOGGING_SYSLOG_TLS_ENABLED` off. (`WEBSSH2_HTTP_TRUST_PROXY` is not a plain boolean: `1` is a hop count there.)

```bash
WEBSSH2_OPTIONS_AUTO_LOG=true
WEBSSH2_SSH_DISABLE_INTERACTIVE_AUTH=false
```

### Array Values

Two formats supported:

**Comma-separated (simple values):**

```bash
WEBSSH2_HTTP_ORIGINS="localhost:3000,*.example.com"
```

**JSON array (complex values or special characters):**

```bash
WEBSSH2_SSH_ALGORITHMS_CIPHER='["aes256-gcm@openssh.com","aes128-ctr"]'
```

### Null Values

Use empty string or `null`:

```bash
WEBSSH2_SSH_HOST=
WEBSSH2_USER_NAME=null
```

## Docker Examples

### Basic Docker Run

```bash
docker run -d \
  -p 2222:2222 \
  -e WEBSSH2_SSH_HOST=ssh.example.com \
  -e WEBSSH2_HEADER_TEXT="Production SSH" \
  -e WEBSSH2_HEADER_BACKGROUND=red \
  -e WEBSSH2_SESSION_SECRET=your-secret-key \
  webssh2:latest
```

### Docker with Modern Security

```bash
docker run -d \
  -p 2222:2222 \
  -e WEBSSH2_SSH_ALGORITHMS_PRESET=modern \
  -e WEBSSH2_SSH_DISABLE_INTERACTIVE_AUTH=false \
  -e WEBSSH2_HEADER_TEXT="Secure SSH Gateway" \
  webssh2:latest
```

### Docker Compose

See `docker-compose.yml` for a complete example configuration.

## Kubernetes ConfigMap Example

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: webssh2-config
data:
  WEBSSH2_LISTEN_PORT: "2222"
  WEBSSH2_SSH_HOST: "ssh.example.com"
  WEBSSH2_SSH_ALGORITHMS_PRESET: "modern"
  WEBSSH2_HEADER_TEXT: "Kubernetes SSH Gateway"
  WEBSSH2_HEADER_BACKGROUND: "blue"
  WEBSSH2_HTTP_ORIGINS: "*.example.com,localhost:*"
```

## Environment-First vs Config File

### Advantages of Environment Variables

- **Security**: No secrets in config files
- **Flexibility**: Easy per-environment configuration
- **Cloud-native**: Works with Docker, Kubernetes, etc.
- **CI/CD friendly**: Easy automated deployment configuration

### When to Use Config Files

- **Development**: Easier to manage many settings locally
- **Complex configurations**: Multiple algorithm arrays
- **Documentation**: Comments and structure in JSON

### Hybrid Approach

You can use both - environment variables override config.json:

```bash
# config.json has base settings
# Environment variables override specific values
WEBSSH2_LISTEN_PORT=3000
WEBSSH2_SSH_HOST=prod.example.com
```

## Validation and Debugging

### Debug Configuration Loading

Enable debug output to see configuration loading:

```bash
DEBUG=webssh2:config,webssh2:envConfig npm start
```

### Validation Errors

If configuration validation fails, the server will:

1. Log validation errors
2. Continue with unvalidated config in development
3. Use default values for invalid settings

### Testing Configuration

Test your environment variable configuration:

```bash
node -e "
import { getConfig } from './app/config.js';
const config = await getConfig();
console.log(JSON.stringify(config, null, 2));
"
```

## Migration from Config File

### Step 1: Identify Current Settings

Review your current `config.json` and identify values to move to environment variables.

### Step 2: Set Environment Variables

Convert config paths to environment variable names:

- `listen.port` → `WEBSSH2_LISTEN_PORT`
- `ssh.algorithms.cipher` → `WEBSSH2_SSH_ALGORITHMS_CIPHER`

### Step 3: Test Configuration

Verify environment variables take precedence over config file settings.

### Step 4: Remove Config File (Optional)

Once satisfied with environment variable configuration, you can remove `config.json`.

## Security Best Practices

1. **Never commit secrets** to version control
2. **Use secure secret management** for `WEBSSH2_SESSION_SECRET` - always set
   it explicitly; relying on the auto-generated secret breaks session
   persistence across restarts and replicas (and logs a
   `session_secret_generated` warning)
3. **Restrict algorithm presets** - use `strict` for high-security environments
4. **Validate origins** - don't use wildcard origins (`*:*`) in production
5. **Use HTTPS** in production environments
6. **Rotate session secrets** regularly

## Troubleshooting

### Environment Variables Not Taking Effect

1. Check variable names are correct (case-sensitive)
2. Ensure `WEBSSH2_` prefix is used
3. Enable debug output: `DEBUG=webssh2:envConfig`
4. Check for typos in boolean values (`true`/`false`)

### Array Parsing Issues  

1. Use comma-separated format for simple values
2. Use JSON format for complex values or special characters
3. Escape quotes properly in shell environments

### Algorithm Configuration Problems

1. Use presets (`modern`, `legacy`, `strict`) for simplicity
2. Individual algorithms must be valid SSH algorithm names
3. Check SSH2 library documentation for supported algorithms
4. Individual algorithm variables override preset values - use this to extend presets with legacy algorithms

## Support

For issues with environment variable configuration:

1. Enable debug output: `DEBUG=webssh2:*`
2. Check the configuration validation output
3. Review this documentation for correct variable names and formats
4. Test with minimal configuration first
