# Constants Overview

This document summarizes core constants used across the WebSSH2 server. Centralizing values improves readability, security, and maintenance.

Location: `app/constants.ts`

## DEFAULTS

- Networking and protocol
  - `LISTEN_PORT` – default HTTP listen port
  - `IO_PATH` – Socket.IO path (e.g., `/ssh/socket.io`)
  - `IO_PING_TIMEOUT_MS`, `IO_PING_INTERVAL_MS` – Socket.IO heartbeat
- SSH/session defaults
  - `SSH_PORT` – default SSH port
  - `SSH_TERM` – default terminal type
  - `TERM_ROWS`, `TERM_COLS` – default terminal size
  - `SSH_READY_TIMEOUT_MS`, `SSH_KEEPALIVE_INTERVAL_MS`, `SSH_KEEPALIVE_COUNT_MAX`
- HTTP/security
  - `HSTS_MAX_AGE_SECONDS` – Strict-Transport-Security max-age
- App defaults
  - `WEBSSH2_CLIENT_PATH`, `CLIENT_FILE`
  - `MAX_AUTH_ATTEMPTS`
  - `SESSION_COOKIE_NAME`
  - `SSO_HEADERS` – the fixed inbound SSO header names (username, password, session); `sso.headerMapping` does not override them

## STREAM_LIMITS

Defaults for the output and per-socket limits (`app/constants/core.ts`):

- `MAX_EXEC_OUTPUT_BYTES` (10 MB), `OUTPUT_RATE_LIMIT_BYTES_PER_SEC` (0, unlimited),
  `SOCKET_HIGH_WATER_MARK` (16 KB): defaults of the `ssh.*` options of the same names
- `MAX_QUEUED_INPUT_BYTES` (4 MB), `MAX_CONCURRENT_EXECS` (4): defaults of
  `ssh.maxQueuedInputBytes` and `ssh.maxConcurrentExecs`
- `RESIZE_MIN_INTERVAL_MS` (50): least time between two resizes passed to the peer
- `MAX_TOTAL_EXEC_OUTPUT_BYTES` (128 MB), `MAX_TOTAL_QUEUED_INPUT_BYTES` (64 MB),
  `MAX_TOTAL_QUEUED_OUTPUT_BYTES` (128 MB): defaults of the process-wide
  `ssh.maxTotal*` options
- `MAX_INPUT_CHUNK_BYTES` (1 MB): largest single `data` payload; a larger one
  disconnects the socket (Socket.IO's own frame limit is 1,000,000 bytes)
- `SSH_DISCONNECT_GRACE_MS` (2000): when a socket goes, its SSH connection
  is ended; if the server has not closed its side within this time, the
  connection is destroyed and whatever it still had queued is dropped
- `INPUT_DIRECT_WRITE_MARK` (16 KB) and `INPUT_FLUSH_INTERVAL_MS` (5):
  terminal input goes straight to the peer while its stream has nothing
  queued and its TCP socket less than 16 KB; otherwise input is merged into
  one buffer and written once the queue has drained, checked every 5 ms

- `MAX_QUEUED_OUTPUT_PACKETS` (4,096) and `MAX_SOCKET_UNREAD_BYTES` (32 MB):
  a client that leaves more unfetched is disconnected on its next request

## CONNECTION_LIMITS

- `MAX_SOCKETS_PER_CLIENT` (32) and `MAX_TOTAL_SOCKETS` (2,000): defaults of
  `ssh.maxSocketsPerClient` and `ssh.maxTotalSockets`
- `REFUSAL_LOG_INTERVAL_MS` (10,000): refused connections are logged at most
  this often per limit, with the number refused since the last record
- `MAX_PRE_LOGIN_MESSAGE_BYTES` (128 KiB): default of
  `ssh.maxPreLoginMessageBytes`, the largest message before login
- `PRE_LOGIN_MEMORY_PERCENT` (25), `PRE_LOGIN_WORST_MESSAGES` (4) and
  `MIN_PRE_LOGIN_SOCKETS` (64): `ssh.maxPreLoginSockets` at `0` is 25 % of
  the memory limit divided by four pre-login messages, at least 64
- `WS_CLOSE_TIMEOUT_MS` (1,000): a WebSocket the gateway closes is destroyed
  when its peer has not answered the close frame in this time
- `PRE_LOGIN_MAX_MESSAGE_CHUNKS` (256) and `MAX_MESSAGE_CHUNKS` (2,048): TCP
  reads one incoming message (WebSocket frame or polling request body) may
  arrive in, before and after login
- `PRE_LOGIN_MAX_MESSAGE_FRAGMENTS` (128) and `MAX_MESSAGE_FRAGMENTS`
  (16,384, the `ws` default): WebSocket fragments one incoming message may
  arrive in, before and after login
- `PRE_LOGIN_PING_TIMEOUT_MS` (20,000): a connection that has not logged in
  and sends nothing for the ping interval plus this long is closed

## SSH_CHANNEL_LIMITS

- `WINDOW_BYTES` (2 MiB): the window ssh2 grants a channel (fixed in ssh2)
- `READ_HIGH_WATER_BYTES` (64 KiB): a shell channel's read buffer; once this
  much waits unread, the window is not re-opened
- `MAX_PACKET_BYTES` (35,000): the largest SSH packet, for the overrun check
- `COALESCE_BYTES` (16 KiB): small chunks from a shell or exec channel are
  merged into blocks of this size as they arrive

## SESSION_CAPACITY

- `RESERVE_BYTES` (4 MiB): default of `ssh.sessionReserveBytes`
- `MEMORY_PERCENT` (60): share of the memory limit that sessions may
  reserve when `ssh.maxSessions` is `0`
- `MIN_PER_CLIENT` (8) and `PER_CLIENT_DIVISOR` (8): `ssh.maxSessionsPerClient`
  at `0` is max(8, ceil(sessions / 8))

## MEMORY_BACKSTOP

- `HIGH_WATER_PERCENT` (70) and `LOW_WATER_PERCENT` (55): defaults of
  `ssh.memoryHighWaterPercent` and `ssh.memoryLowWaterPercent`
- `INTERVAL_MS` (250): how often memory is sampled; every
  `SWEEP_EVERY_TICKS` (4) samples, once a second, the budgets are re-measured
- `FLOOR_SOCKETS` (4): nothing is shed while this many sockets or fewer are
  connected
- `MIN_SOCKET_BYTES` (256 KB): a socket holding less in the budgets is never
  shed
- `COLLECT_EVERY_MS` (10,000): over the high-water mark with nothing to
  shed, a full garbage collection is forced at most this often

## TELNET_DEFAULTS

- `PORT`, `TIMEOUT_MS`, `TERM`, `EXPECT_TIMEOUT_MS`, `IO_PATH`, and the login
  prompt patterns: defaults of the `telnet.*` options
- `MAX_SUBNEGOTIATION_BYTES` (1024): longest subnegotiation the parser keeps;
  a longer one is discarded up to its `IAC SE` and ignored
- `MAX_PENDING_NEGOTIATION_BYTES` (64 KB): negotiation messages (replies,
  offers, window size) are dropped while this much is already queued for a
  peer that is not reading
- `MAX_TERMINAL_TYPE_REPLIES` (8): TERMINAL-TYPE requests answered per
  connection. Other options are answered once per state change: a repeated
  `DO`, `DONT`, `WILL` or `WONT` that changes nothing gets no reply, and the
  replies to one packet go out in a single write

## SESSION_STORE_LIMITS

- Bounds the in-memory session store (`app/middleware/ephemeral-session-store.ts`):
  - `MAX_ESTABLISHED_SESSIONS` (10,000) and `MAX_ESTABLISHED_BYTES` (64 MiB):
    sessions an SSH login has succeeded with
  - `MAX_PROVISIONAL_SESSIONS` (1,000) and `MAX_PROVISIONAL_BYTES` (16 MiB):
    every other stored session
  - `PROVISIONAL_TTL_MS` (10 minutes): lifetime of a provisional session
  - `MAX_SESSION_BYTES` (128 KiB): a larger serialised session is not stored
  - `MAX_ESTABLISHED_PER_CLIENT` (1,000) and `MAX_ESTABLISHED_BYTES_PER_CLIENT`
    (8 MiB): established sessions one client address may hold; past them that
    client's own least recently saved session is evicted
  - `MAX_ESTABLISHED_PER_NETWORK` (2,000) and `MAX_ESTABLISHED_BYTES_PER_NETWORK`
    (16 MiB): the same for one network (IPv4 /24, IPv6 /48)

Each pool evicts only its own least recently saved sessions. See
[Session store limits](ENVIRONMENT-VARIABLES.md#session-store-limits).

## SFTP_LIMITS (download and shell-backend bounds)

- `DOWNLOAD_READ_AHEAD_BYTES` (4 MiB): reads in flight plus chunks waiting to
  be sent, per download
- `MAX_SHELL_COMMAND_OUTPUT_BYTES` (8 MiB) and `MAX_SHELL_COMMAND_STDERR_BYTES`
  (64 KiB): output kept from one `shell` backend command
- `MAX_DIRECTORY_ENTRIES` (10,000) and `MAX_DIRECTORY_BYTES` (8 MiB): entries
  one SFTP listing looks at, and bytes of reply it keeps (each entry's name
  and full path as JSON, plus 256 bytes for its other fields); past either
  the listing stops, flagged `truncated`. Entries with a name longer than
  `MAX_FILENAME_LENGTH` (255) are left out and counted in `omitted`

## ENV_LIMITS

- Controls server-side acceptance of env vars forwarded to SSH:
  - `MAX_PAIRS` (default 50)
  - `MAX_KEY_LENGTH` (default 32)
  - `MAX_VALUE_LENGTH` (default 512)

Applied in:

- URL parsing: `parseEnvVars()` (utils)
- Session → SSH transform: `SSHServiceImpl` (services/ssh/ssh-service)

## HTTP

- Common HTTP codes and header names used internally:
  - `OK`, `UNAUTHORIZED`, `FORBIDDEN`, `INTERNAL_SERVER_ERROR`
  - `AUTHENTICATE`, `REALM`, `AUTH_REQUIRED`, `COOKIE`, `PATH`, `SAMESITE_POLICY`, `SESSION_SID`, `CREDENTIALS_CLEARED`

## HEADERS

- Canonical header names used by the security middleware:
  - `CONTENT_SECURITY_POLICY`
  - `X_CONTENT_TYPE_OPTIONS`
  - `X_FRAME_OPTIONS`
  - `X_XSS_PROTECTION`
  - `REFERRER_POLICY`
  - `PERMISSIONS_POLICY`
  - `STRICT_TRANSPORT_SECURITY`

Used in:

- `app/security-headers.ts` (`SECURITY_HEADERS`, `createCSPMiddleware`)

## SOCKET_EVENTS (Host Key Verification)

Location: `app/constants/socket-events.ts`

The following socket events were added for host key verification:

| Constant | Event Name | Direction | Description |
|----------|-----------|-----------|-------------|
| `HOSTKEY_VERIFY` | `hostkey:verify` | Server → Client | Request client to verify an unknown host key |
| `HOSTKEY_VERIFY_RESPONSE` | `hostkey:verify-response` | Client → Server | Client's accept/reject/trusted decision |
| `HOSTKEY_VERIFIED` | `hostkey:verified` | Server → Client | Key verified successfully, connection proceeds |
| `HOSTKEY_MISMATCH` | `hostkey:mismatch` | Server → Client | Key mismatch detected, connection refused |
| `HOSTKEY_ALERT` | `hostkey:alert` | Server → Client | Unknown key warning (connection proceeds) |
| `HOSTKEY_REJECTED` | `hostkey:rejected` | Server → Client | Unknown key rejected by policy |

See [host-key-protocol.md](../host-key-protocol.md) for full payload schemas and sequence diagrams.

## Where These Are Used

- Routing and connection setup: `app/routes/routes-v2.ts`, `app/connectionHandler.ts`
- Middleware and security: `app/middleware/`, `app/security-headers.ts`
- SSH behavior and env handling: `app/services/ssh/ssh-service.ts`
- Socket behavior: `app/socket-v2.ts`, `app/socket/adapters/service-socket-adapter.ts`
- Host key verification: `app/services/host-key/host-key-verifier.ts`

## Conventions

- Use numeric separators for readability: `31_536_000` (1 year, seconds)
- Encode units in names: `..._MS`, `..._SECONDS`
- Prefer referencing constants over literals in new code

## Changing Defaults

- Update values in `app/constants.ts`
- If behavior is user-configurable, add or reference the corresponding config or environment variable in `docs/CONFIG.md` and `docs/ENV_VARIABLES.md`
