# Logging Strategy

## Vision

- Emit structured, security-focused telemetry for every critical SSH interaction, using JSON as the canonical event payload.
- Support multiple transports (stdout by default, optional syslog) without forcing runtime restarts or code changes.
- Preserve privacy by masking secrets, dropping high-volume clutter, and normalising metadata.

## Guiding Principles

- Prefer pure data assembly functions that return `Result` objects so failures are observable and non-fatal.
- Keep modules small and transport-agnostic; compose via dependency injection.
- Never log credentials, private key material, or raw terminal content.
- Default to UTC ISO-8601 timestamps and stable field keys.
- Reject events that exceed size thresholds or include unsafe characters for downstream systems.

## Event Model

Each log event combines core metadata with an event-specific payload. Core fields:

| Field | Type | Notes |
| --- | --- | --- |
| `ts` | string | RFC 3339 UTC timestamp. |
| `level` | `debug`\|`info`\|`warn`\|`error` | Inclusive severity ladder. |
| `event` | string | One of the catalogued event identifiers. |
| `session_id` | string | Branded session identifier from the session store. |
| `request_id` | string | Correlates HTTP request, socket, and downstream actions. |
| `client_ip` | string | Resolved client IP (trusting configured proxy chain). |
| `client_port` | number | Client source port when available. |
| `client_source_port` | number | Backing TCP port observed from the socket connection (post-proxy). |
| `user_agent` | string | Normalised browser agent string (logged on `session_init` only). |
| `username` | string | Normalised username when known. |
| `target_host` | string | Final SSH target hostname or IP. |
| `target_port` | number | Final SSH target port. |
| `protocol` | string | `ssh` or `telnet` (the socket's namespace); `sftp` or `scp` once supported. |
| `subsystem` | string | `shell`, `sftp`, `scp`, or `exec`. |
| `status` | string | `success` or `failure` semantics per event. |
| `duration_ms` | number | Milliseconds captured via monotonic timers. |
| `bytes_in`/`bytes_out` | number | Aggregate stream counters when available. |

### Event Catalog

#### Authentication Events

| Event | Description |
| --- | --- |
| `auth_attempt` | User initiated authentication (password or key) |
| `auth_success` | Authentication completed successfully. For telnet, logged only when the automated login (`telnet.auth.loginPrompt`) is seen to succeed; a failed one (`telnet.auth.failurePattern`) is an `auth_failure`. Without `loginPrompt` the gateway cannot tell, and logs neither |
| `auth_failure` | Authentication rejected by SSH server (wrong credentials) |
| `credential_replay` | The user's stored password typed into the shell on request (`allowReplay`) |
| `credential_replay_refused` | Replay refused because the session's credentials are server-configured (`user.*`, including when the SSO middleware fills them in); `data.credential_source` is `config`. Never carries a credential |

#### Connection Events

| Event | Description |
| --- | --- |
| `connection_failure` | Connection failed before authentication (network, algorithm mismatch, timeout) |

The `connection_failure` event differs from `auth_failure`:

- `auth_failure`: SSH server rejected credentials (user error)
- `connection_failure`: Connection could not be established (infrastructure/config issue)

The `connection_failure` event includes an `errorType` field with one of:

- `algorithm`: Server and client have no compatible algorithms
- `network`: Network unreachable, connection refused or reset
- `dns`: DNS lookup failures (`getaddrinfo ENOTFOUND`, `EAI_AGAIN`, `EAI_NONAME`)
- `timeout`: Connection or handshake timed out (`connect ETIMEDOUT`, ssh2's `readyTimeout`)
- `unknown`: Other unexpected failures

#### Algorithm Events (opt-in)

| Event | Description |
| --- | --- |
| `ssh_algorithms_negotiated` | An SSH handshake completed. Logged only with `ssh.algorithmAudit.enabled`; `info`, or `warn` with `reason: algorithms_out_of_profile` when the negotiated set falls outside `ssh.algorithmAudit.profile` |

It is logged when key exchange completes, before authentication, so a
connection whose login then fails is still logged; `status: success` means
the handshake succeeded, not the login. The event's context carries `connectionId`, `targetHost`, `targetPort`,
`sessionId` and `username`; never a password or key. Its `data`:

- `kex`, `serverHostKey`, `cipher`, `mac`, `compress`: the negotiated
  algorithms (client to server). `mac` is `null` for an AEAD cipher.
- `serverToClient`: `cipher`, `mac` and `compress` for the other direction,
  present only when they differ.
- `profile` and `outOfProfile`: with a profile set, its name (or `custom`)
  and the categories (`kex`, `serverHostKey`, `cipher`, `mac`) outside it.

```json
{"level":"warn","event":"ssh_algorithms_negotiated","message":"SSH algorithms negotiated outside the cnsa1 profile: kex, serverHostKey, cipher","context":{"targetHost":"10.0.0.5","targetPort":22,"connectionId":"…","status":"success","reason":"algorithms_out_of_profile"},"data":{"kex":"curve25519-sha256","serverHostKey":"ssh-ed25519","cipher":"chacha20-poly1305@openssh.com","mac":null,"compress":"none","profile":"cnsa1","outOfProfile":["kex","serverHostKey","cipher"]}}
```

Configure it in [CONFIG-JSON.md](./configuration/CONFIG-JSON.md#ssh-algorithm-audit-sshalgorithmaudit).

#### Startup Events

| Event | Description |
| --- | --- |
| `security_posture` | A permissive security setting is active (warn). Among them, `reason: ssh_weak_algorithms_allowed` names the SHA-1 (`*-sha1` key exchange, `ssh-rsa`, `ssh-dss`, `hmac-sha1*`) and CBC ciphers the effective `ssh.algorithms` lists allow, in the message and in `data.algorithms`. It is a log line only; what is negotiated doesn't change. `reason: session_secret_example_value` means `session.secret` is a value published in the examples or documentation. `reason: ssh_allowed_subnets_allow_all` (or `telnet_allowed_subnets_allow_all`) means the list has a `0.0.0.0/0`, `*.*.*.*` or `::/0` entry, which allows every address of that family. `reason: socket_per_client_limit_off` (logged once, at the first such connection) means Socket.IO connections come from a loopback or private address with `http.trustProxy` unset, so `ssh.maxSocketsPerClient` is not applied to them (`ssh.maxTotalSockets` still is) |
| `env_boolean_invalid` | A boolean environment variable held something other than true/false, 1/0, yes/no or on/off; it was ignored and the configured or default value kept. `data.source` names the variable |
| `allowed_subnets_config_invalid` | An `ssh.allowedSubnets` or `telnet.allowedSubnets` entry did not parse and was dropped; `reason` names the setting and the entry, or says that no valid entry is left and every target is refused |
| `algorithm_audit_config_invalid` | An `ssh.algorithmAudit` value was invalid and ignored; `data.source` names `config.json` or the variable |
| `connection_info_config_invalid` | An `options.connectionInfo` value was not a boolean; the option stays off. `data.source` names `config.json` or the variable |

#### Session Events

| Event | Description |
| --- | --- |
| `session_init` | WebSocket connection established, session created |
| `session_start` | SSH shell or subsystem opened; for telnet, the TCP connection to the target opened (`protocol: telnet`) |
| `session_end` | Session terminated (user logout, disconnect, timeout) |

#### Terminal Events

| Event | Description |
| --- | --- |
| `ssh_command` | Shell command execution via exec channel |
| `pty_resize` | Terminal dimensions changed |
| `idle_timeout` | Session terminated due to inactivity |

#### Policy Events

| Event | Description |
| --- | --- |
| `policy_block` | Action denied by security policy. `reason: "session_credentials_withheld"`: a telnet socket did not use the SSH credentials kept in the session and prompted instead; `data.credentialSource` is `basicAuth`, `config` or `post`. `reason: "url_credentials"`: a page request carried credentials in its query string and got 400; `data.params` names the parameters, never their values. `reason: "same_origin_cross-site"` or `"same_origin_unverified-origin"`: another site made the browser request `/ssh/clear-credentials`; `data` has the route, `origin` and `secFetchSite` |
| `csp_violation` | Content-Security-Policy violation report received at `/ssh/csp-report` (report-only or enforce mode); rate-limited; logged at warn level |
| `error` | Unexpected system failure (include `error_code` and `reason`). A request that fails before or in a route (a malformed JSON body or URL, say) is one `error` record with `data.statusCode`, `method` and `path` and the client address, never a stack trace; `warn` for a 4xx, `error` for a 500. The client gets the status text only |
| `socket_payload_invalid` | Client socket event payload failed validation and was rejected; `data.socket_event` names the event, `reason` the validation error (never the payload) |
| `socket_origin_rejected` | A browser Socket.IO handshake (polling or WebSocket, SSH or telnet) was refused: its `Origin` is not listed in `http.origins` and it did not present a valid page token, or its `Origin` is `null` or malformed; `data` has `path`, `origin`, `secFetchSite` and `step` (`null-origin`, `malformed-origin`, `unverified-cross-site`, `missing-token`, `no-session-token`, `token-mismatch`, `token-expired`), `reason` is `socket_origin_<step>`; the token and cookie are never logged |
| `socket_handler_error` | A socket event handler threw or rejected; the client gets a generic `ssherror` |
| `socket_limit` | A per-socket limit was reached; `data.limit` names it: `input_queue` (queued terminal input passed `ssh.maxQueuedInputBytes`; the socket is disconnected), `input_chunk` (one `data` payload was over 1 MB; the socket is disconnected), `total_input_queue` (queued input across all sockets passed `ssh.maxTotalQueuedInputBytes`; this socket held more than the one asking and is disconnected), `total_output_queue` (output queued across all sockets passed `ssh.maxTotalQueuedOutputBytes`; this socket held the most and is disconnected), `exec_concurrency` (an `exec` was refused under `ssh.maxConcurrentExecs`), `sftp_concurrency` (an SFTP request was refused under `ssh.sftp.maxConcurrentOperations`), `output_backlog` (the client left too much output unfetched; disconnected), `memory` (a login was refused or the socket shed by the memory backstop), `login_in_flight` (an `authenticate` arrived while another login was running and was ignored), `sessions` / `sessions_per_client` (a login was refused because every session slot under `ssh.maxSessions` is taken, or its client address holds `ssh.maxSessionsPerClient`; logged at most once every 10 seconds per kind with `refused`, `max_sessions` and `max_sessions_per_client`), `connections_pre_login_replaced` (`ssh.maxPreLoginSockets` was full and the oldest connection that has not logged in was closed for a new one), or `connections_per_client` / `connections_total` / `connections_pre_login` (a Socket.IO handshake was refused under `ssh.maxSocketsPerClient`, `ssh.maxTotalSockets` or `ssh.maxPreLoginSockets`; logged at most once every 10 seconds per limit, with `refused` (the number refused since the last record), `open_total`, `max_total` and `max_per_client`) |
| `memory_pressure` | The memory backstop changed state; `data.state` is `memory_high` (above the high-water mark: new sockets and logins refused), `memory_shed` (sockets shed), or `memory_normal` (back under the low-water mark); `data` also carries `pressure_percent`, `sockets`, `shed` and `refused` counts, `forced_gc` (full garbage collections forced since the last `memory_normal`, with nothing left to shed) and `gc_method` (`gc` with `--expose-gc`, `query_objects` without it, or `none`) |
| `process_error` | An exception or promise rejection reached the process level; `reason` is `uncaught_exception` (the server exits with code 1 for its supervisor to restart) or `unhandled_rejection` (the server keeps running) |

#### SFTP Events

| Event | Description |
| --- | --- |
| `sftp_list` | Directory listing requested |
| `sftp_stat` | File metadata requested |
| `sftp_mkdir` | Directory created |
| `sftp_delete` | File or directory deleted |
| `sftp_upload_start` | File upload initiated |
| `sftp_upload_chunk` | Upload chunk transferred |
| `sftp_upload_complete` | Upload finished successfully |
| `sftp_upload_cancel` | Upload cancelled by user or error |
| `sftp_download_start` | File download initiated |
| `sftp_download_chunk` | Download chunk transferred |
| `sftp_download_complete` | Download finished successfully |
| `sftp_download_cancel` | Download cancelled by user or error |

#### Prompt Events

| Event | Description |
| --- | --- |
| `prompt_sent` | Interactive prompt sent to user |
| `prompt_response` | User responded to prompt |
| `prompt_timeout` | Prompt timed out waiting for response |
| `prompt_error` | Error processing prompt |

### Log Levels

| Level | Usage |
| --- | --- |
| `error` | Unexpected system failures, bugs, unrecoverable conditions |
| `warn` | Expected failure conditions (wrong password, config mismatch, recoverable errors) |
| `info` | Normal operations (session start, auth success, significant state changes) |
| `debug` | Detailed tracing, diagnostic information, verbose operational data |

Event payloads should be defined in TypeScript using discriminated unions so the compiler enforces completeness.

## Transport Architecture

1. **Stdout transport (default)**
   - Writes newline-delimited JSON to `process.stdout`.
   - Honors log level filtering per configuration.
   - Resilient to partial writes by buffering in memory and draining on `drain` events.

2. **Syslog transport (optional)**
   - Implements RFC 5424 structured data, with TLS per RFC 5425 and octet-counted framing per RFC 6587.
   - Adds structured data block `[webssh2@<enterprise-id> ...]` with high-signal attributes.
   - One connection per process, shared by every logger and closed when the server shuts down.
   - Reconnects with exponential backoff while records are waiting, and reports connection errors on stderr at most once per 30 seconds.

Transports must be pluggable; attaching or detaching one cannot impact the core log formatting pipeline.

## Configuration Surface

Environment variables (all prefixed `WEBSSH2_LOGGING_`):

- `LEVEL`: minimum severity to emit (`info` default).
- `STDOUT_ENABLED`: enable/disable stdout delivery (defaults to `true`).
- `STDOUT_MIN_LEVEL`: override for stdout transport only.
- `SYSLOG_ENABLED`: enable RFC 5424 forwarding (defaults to `false`).
- `SYSLOG_HOST`, `SYSLOG_PORT`, `SYSLOG_APP_NAME`, `SYSLOG_ENTERPRISE_ID`: syslog endpoint metadata.
- `SYSLOG_TLS_ENABLED`, `SYSLOG_TLS_CA_FILE`, `SYSLOG_TLS_CERT_FILE`, `SYSLOG_TLS_KEY_FILE`, `SYSLOG_TLS_REJECT_UNAUTHORIZED`: TLS configuration.
- `SYSLOG_BUFFER_SIZE`, `SYSLOG_FLUSH_INTERVAL_MS`: client-side buffering controls.
- `SYSLOG_INCLUDE_JSON`: append the JSON payload after the structured data block when `true`.

Configuration is parsed through the existing env-mapper, validated via zod schemas, and passed to the services by `createServices`.

### Runtime Controls (Phase 2)

Structured logging can now be tuned at runtime through `logging` entries in the primary config (`config.json` or environment overrides):

- `logging.minimumLevel`: adjusts the inclusive severity threshold across every structured logger.
- `logging.controls.sampling`: accepts a `defaultSampleRate` and optional `rules[]` keyed by event name (or `*`) to drop high-volume events deterministically.
- `logging.controls.rateLimit`: provides `rules[]` with `limit`, `intervalMs`, and optional `burst` tokens for per-event or wildcard throttling. Buckets are kept once per process and per client address (`client_ip`, which comes from `X-Forwarded-For` only when the connection is from a proxy trusted by `http.trustProxy`), so they hold across Socket.IO connections; at most 10,000 buckets are kept, least recently used first out.

Environment overrides keep these controls in sync without touching `config.json`:

- `WEBSSH2_LOGGING_LEVEL` → `logging.minimumLevel`
- `WEBSSH2_LOGGING_STDOUT_ENABLED` → `logging.stdout.enabled`
- `WEBSSH2_LOGGING_STDOUT_MIN_LEVEL` → `logging.stdout.minimumLevel`
- `WEBSSH2_LOGGING_SAMPLING_DEFAULT_RATE` → `logging.controls.sampling.defaultSampleRate`
- `WEBSSH2_LOGGING_SAMPLING_RULES` → `logging.controls.sampling.rules` (JSON array)
- `WEBSSH2_LOGGING_RATE_LIMIT_RULES` → `logging.controls.rateLimit.rules` (JSON array)
- `WEBSSH2_LOGGING_SYSLOG_ENABLED` → `logging.syslog.enabled`
- `WEBSSH2_LOGGING_SYSLOG_HOST` / `WEBSSH2_LOGGING_SYSLOG_PORT` → `logging.syslog.host` / `port`
- `WEBSSH2_LOGGING_SYSLOG_APP_NAME` → `logging.syslog.appName`
- `WEBSSH2_LOGGING_SYSLOG_ENTERPRISE_ID` → `logging.syslog.enterpriseId`
- `WEBSSH2_LOGGING_SYSLOG_BUFFER_SIZE` → `logging.syslog.bufferSize`
- `WEBSSH2_LOGGING_SYSLOG_FLUSH_INTERVAL_MS` → `logging.syslog.flushIntervalMs`
- `WEBSSH2_LOGGING_SYSLOG_INCLUDE_JSON` → `logging.syslog.includeJson`
- `WEBSSH2_LOGGING_SYSLOG_TLS_*` → `logging.syslog.tls.*`

### Transports

- **Stdout (default)**
  - Bounded queue (default 1000 events) with drain awareness.
  - Optional per-transport minimum level via `WEBSSH2_LOGGING_STDOUT_MIN_LEVEL`.
- **Syslog (optional)**
  - RFC 5424 serializer with deterministic structured data under `webssh2@<enterpriseId>`.
  - Octet-counted framing over TCP with automatic reconnect and exponential backoff.
  - Optional TLS (RFC 5425) with filesystem-backed credentials and toggleable certificate validation.
  - Dual-delivery supported; enable both stdout and syslog when operating in hybrid environments.

`StructuredLogger#snapshotMetrics()` exposes counters for published, sampled, rate-limited, and queue-dropped events to aid operational dashboards.

### Syslog Forwarding

Enabling syslog only requires host and port:

```bash
WEBSSH2_LOGGING_SYSLOG_ENABLED=true \
WEBSSH2_LOGGING_SYSLOG_HOST=syslog.example.com \
WEBSSH2_LOGGING_SYSLOG_PORT=6514 \
WEBSSH2_LOGGING_SYSLOG_TLS_ENABLED=true \
WEBSSH2_LOGGING_SYSLOG_TLS_CA_FILE=/etc/pki/ca.pem
```

Key behaviours:

- Severity is derived from the structured `level` and emitted under facility `local0` by default.
- Structured data includes event metadata (`session_id`, `username`, `client_ip`, `connection_id`).
- When `WEBSSH2_LOGGING_SYSLOG_INCLUDE_JSON=true`, the JSON payload is appended after the structured data block for downstream enrichment.
- Buffered queue (`WEBSSH2_LOGGING_SYSLOG_BUFFER_SIZE`) and flush cadence (`WEBSSH2_LOGGING_SYSLOG_FLUSH_INTERVAL_MS`) guard against slow collectors. Each record is sent at most once; if the queue is exhausted the logger records a `TransportBackpressureError`, drops new events non-fatally and reports the number dropped on stderr (within 5 seconds of the first drop, and when the server shuts down).
- TLS credentials are read during transport initialisation; invalid paths leave syslog disabled with a warning on stderr.

## Implementation Milestones

1. Replace the current `Logger` interface with a structured logger accepting `{ level, event, data }`.
2. Implement shared utilities for timestamps, correlation IDs, byte counters, and error serialisation (`Result` based).
3. Instrument authentication, session, and SSH services to emit events with exhaustive metadata.
   Capture client network fingerprint (IP, port, user agent) during the initial socket handshake.
4. Layer in syslog transport once stdout coverage is complete and validated.
5. Add integration tests that assert log production for representative socket flows.

## Testing Expectations

- Unit tests for formatter correctness, field validation, and masking logic.
- Integration tests (Vitest) that exercise authentication and command execution flows, asserting emitted events against Golden JSON snapshots.
- Playwright smoke tests ensuring critical user actions result in log output.
- Chaos tests (optional) simulating syslog disconnects to confirm buffered resend.

## Operational Guidance

- stdout logs are container-friendly and should be shipped via the hosting platform.
- Syslog transport is opt-in; operators must provision certificates and network routes.
- Document the event schema in release notes so SIEM parsers stay in sync.
- Provide scripts for validating syslog connectivity (e.g., `openssl s_client`).
- Every record is one line. Text inside a record (a username, a reason) has
  its control characters escaped: C0 by JSON, and DEL, the C1 controls and
  U+2028/U+2029 as `\uXXXX` too, so a terminal or a Unicode-aware line
  splitter sees the same single line. A `reason` longer than 512 characters
  is cut, never the record dropped. In syslog structured data `\`, `"` and `]`
  are escaped as RFC 5424 requires.
- `DEBUG=webssh2:*` output is unstructured troubleshooting text on stderr.
  Control characters in it are escaped, so each call stays on one line, but
  do not ship it to the sink that holds the audit records.

## Current Progress

- `app/logging/` contains the structured formatter, log level helpers, stdout transport, and application-facing logger factory.
- `app/logger.ts` exposes `createAppStructuredLogger` and now emits structured `error` events in addition to legacy console output.
- Socket authentication/terminal adapters publish structured events for auth attempts, successes/failures,
  exec activity, and capture client network metadata for downstream events.
- Unit coverage lives under `tests/unit/logging/`, validating formatting, level filtering, socket context derivation, and stdout backpressure handling.

## Future Enhancements

- Support OpenTelemetry log record export once Node SDK stabilises.
- Introduce demand-based sampling for high-frequency events (e.g., `pty_resize`, `sftp_*_chunk`).
- Extend event catalog as new features (SCP subsystem) ship.
- Publish schema versioning to allow consumers to detect breaking changes.
