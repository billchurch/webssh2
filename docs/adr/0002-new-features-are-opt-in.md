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

The Socket.IO transport follows the same rule. Only the operator sets it;
there is no per-request override, and an invalid value is dropped with a
warning.
