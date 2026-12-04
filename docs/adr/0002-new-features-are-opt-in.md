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

The Socket.IO transport follows the same rule. Only the operator sets it;
there is no per-request override, and an invalid value is dropped with a
warning.
