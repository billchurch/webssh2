# ADR 0002: New features are opt-in, and upgrades don't change behaviour

- **Status:** Accepted
- **Date:** 2026-05-02
- **Issue/PR:** [#513](https://github.com/billchurch/webssh2/pull/513), [#542](https://github.com/billchurch/webssh2/pull/542)

A new feature defaults off. While it is off, the server leaves its field
out of the client config entirely rather than sending `false`. With every
opt-in left at its default, an upgrade changes nothing the user can see. A
misconfigured opt-in feature logs a warning and falls back to off; it never
stops the server.

Permissive security defaults (host-key verification off, empty
`allowedSubnets`) stay as they are for the same reason. At startup, a
`security_posture` warning names each one that is active.

Exceptions:

- (a) A bug fix that brings two flows into line may change behaviour. For
  example, `ssh.term` is now always sent as the default TERM
  ([#572](https://github.com/billchurch/webssh2/issues/572), [#573](https://github.com/billchurch/webssh2/pull/573)), which moved manual `/ssh` sessions to
  `xterm-256color`.
- (b) A breaking change released as a major version with `!`, such as the
  host-key-seed CLI's dry run ([#528](https://github.com/billchurch/webssh2/issues/528)).
- (c) Added 2026-12-03: reordering SSH algorithm preferences within an
  unchanged or larger set, so that connections negotiate the strongest
  algorithm both sides support, is allowed in a minor release. Every server
  that connected before still connects; only what is negotiated changes. For
  example, the default key exchange, cipher and MAC lists are ordered
  strongest first ([#683](https://github.com/billchurch/webssh2/issues/683)).
  Removing an algorithm, or changing the host-key order (a server with
  several host-key types would present a different key, and saved host keys
  would no longer match), still needs a major release.
- (d) Added 2026-12-04: a security fix may turn a permissive default off in
  a minor release, with an upgrade note in `docs/configuration`. Credential
  replay (`options.allowReplay`) types the session's password into the
  terminal, so it now defaults to `false`; operators who want it set
  `options.allowReplay: true` (`WEBSSH2_OPTIONS_ALLOW_REPLAY=true`). Whatever
  the setting, replay only ever sends a password the user typed for the
  current connection, never the server-configured `user.password` (also
  when the SSO middleware fills it in).
- (e) Added 2026-12-04: a security fix may tighten a default in a minor or
  patch release when leaving it permissive would expose users. The Socket.IO
  handshake check is one: a browser handshake must come from an origin
  listed in `http.origins` or present the token that the gateway put in its
  own page. A page that opens the socket without being
  served by the gateway now needs its origin in `http.origins`; the upgrade
  note in `docs/configuration/CONFIG-JSON.md` says so.
- (f) Added 2026-12-04: a resource limit that only a misbehaving client or
  peer reaches may ship on by default, or be tightened, in a minor release as
  a security fix, when its default sits well above normal interactive use. A
  limit with no safe default of that kind stays opt-in. The limits added under
  this exception:
  - per Socket.IO connection: `ssh.socketHighWaterMark` (now applied on every
    transport, not only WebSocket), `ssh.maxQueuedInputBytes` and
    `ssh.maxConcurrentExecs`; a socket also runs one login at a time and one
    shell per connection;
  - across the process: `ssh.maxTotalExecOutputBytes`,
    `ssh.maxTotalQueuedInputBytes` and `ssh.maxTotalQueuedOutputBytes`, and
    a memory backstop (`ssh.memoryHighWaterPercent`,
    `ssh.memoryLowWaterPercent`) that refuses new work and sheds the sockets
    holding the most near the heap or container limit, and forces a garbage
    collection when it has nothing left to shed;
  - open Socket.IO connections: at most `ssh.maxSocketsPerClient` (32) per
    client address and `ssh.maxTotalSockets` (2,000) in all, refused at the
    handshake. So that an upgrade does not cap a reverse-proxy deployment
    without `http.trustProxy` at 32 users, the per-address cap is not
    applied to a loopback or private peer while `http.trustProxy` is unset
    (one `security_posture` warning says so). Before a login, one message
    may be at most `ssh.maxPreLoginMessageBytes` (128 KiB), at most
    `ssh.maxPreLoginSockets` connections may be open without a login (by
    default derived from the memory limit: 512 with 1 GiB; when full, the
    oldest of them is closed for a new one, and one silent for 45 s is
    closed), one message arrives in at most 256 TCP reads before login and
    2,048 after, and in at most 128 WebSocket fragments before login and
    16,384 after, and a closed WebSocket whose peer does not answer is
    destroyed after 1 second;
  - logged-in sessions: at most `ssh.maxSessions` at once, by default 60 %
    of the memory limit divided by `ssh.sessionReserveBytes` (4 MiB): 76
    with 512 MiB, 153 with 1 GiB, 614 with 4 GiB (approved on by default,
    with an upgrade note in `docs/configuration/CONFIG-JSON.md`), and at
    most `ssh.maxSessionsPerClient` per client address (max(8, ceil of an
    eighth)), exempted like the per-address socket cap. A slot is taken only
    by a login that succeeded, and no session is closed to make room. A
    paused SSH shell holds at most about one channel window, a server that
    sends past its window is disconnected, and output in tiny packets is
    merged as it arrives;
  - the in-memory session store keeps sessions that have not yet completed an
    SSH login in a separate pool of 1,000 with a 10-minute lifetime, stores
    no session for a request that carries only page options, and lets one
    client address hold at most 1,000 established sessions (8 MiB) and one
    network (IPv4 /24, IPv6 /48) at most 2,000 (16 MiB);
  - SFTP downloads and the shell file backend's command output are bounded,
    and one socket runs at most `ssh.sftp.maxConcurrentOperations` SFTP
    requests at once.

  Normal use is unchanged; each limit is documented in `docs/configuration/`.
- (g) Added 2026-12-04: under the same rule as (e), page requests refuse a
  `password`, `privateKey` or `passphrase` in the query string with `400`.
  The bundled client logged in on load with them, and a GET link carries no
  `Origin` for the credential POST check (ADR 0001) to judge, so a link
  from any site could log a visitor in. Links that named credentials must
  move to the login form, a credential POST or Basic Auth; the upgrade note
  in `docs/configuration/URL-PARAMETERS.md` says how. Two smaller changes
  ship with it and need no action: `/ssh/clear-credentials` refuses
  requests another site causes, and a login by host name now resolves the
  name once and refuses at once when too many lookups are in progress.
  The `__Host-` session cookie name stays opt-in (`session.name`).
- (h) Added 2026-12-05: under the same rule as (e), host key verification
  decides per host and port, not per key type. When a store holds any key
  for a host, a presented key of a type it holds no key of is refused as a
  mismatch, where it used to be treated as an unknown host (a prompt, or
  `unknownKeyAction`). With the client store enabled,
  `unknownKeyAction: 'reject'` now refuses unknown keys instead of being
  ignored. So that seeded hosts keep connecting, the gateway lists the
  host-key algorithms of a host's stored key types first; this reorders
  only within the configured set, and only towards keys that are already
  trusted, so it is not the host-key reordering that (c) reserves for a
  major release. There is no opt-in to accept a new key type for a known
  host: adding the key to the store is the upgrade path. The upgrade note
  is in `docs/configuration/CONFIG-JSON.md`.

The Socket.IO transport follows the same rule. Only the operator sets it;
there is no per-request override, and an invalid value is dropped with a
warning.
