# ADR 0013: Parse SSH targets and credentials once, at the entry points

- **Status:** Accepted
- **Date:** 2026-12-03
- **Issue/PR:** [#661](https://github.com/billchurch/webssh2/issues/661)

An SSH target (host, port, terminal type) and credentials are parsed once,
where they enter the server: the HTTP route adapters (`GET /ssh/host`,
`POST /ssh`), the Basic Auth and SSO middleware, the config's `user.*`
credentials, and the socket's `authenticate` event. `parseSshTarget` and
`parseCredentials` (`app/validation/ssh-target.ts`) return `SshTarget` and
`Credentials`, branded types that only these parsers can make. Layers past
the entry points take those types and do not check them again.

Invalid input converges on one rule per field, on every path:

- **Port:** an integer 1-65535 written as decimal digits, as a string or a
  number. Empty or missing means `ssh.port`, the socket included (the telnet
  socket uses `telnet.defaultPort` and `telnet.term`). Anything else is
  rejected; nothing is truncated or clamped.
- **Host:** trimmed, non-empty, at most 256 characters, with no whitespace,
  control or invisible format characters. There is no hostname grammar:
  `allowedSubnets` and DNS resolution stay the access control.
- **Term:** `^[A-Za-z0-9._+-]{1,64}$`. An invalid one is replaced by
  `ssh.term` with a log line; it never refuses a connection.
- **Credentials:** a username that is non-empty after trimming; optional
  password, private key and passphrase strings, kept as given; the
  passphrase only with a key. The parser checks shape only. Whether the
  credentials carry a usable method stays with the auth method policy,
  which counts any non-empty password, even one of spaces.

An invalid target field gets a specific message ("Invalid host",
"Invalid port"), on the socket and as HTTP 400 JSON. Credential problems
keep their generic message.

The session is storage, not a typed value, so credentials an HTTP route
stored there are parsed again when the socket reads them. Typing the
session itself is separate work.

These changes reach users only on invalid input, apart from the socket's
default port, which now follows `ssh.port`; they fall under
[ADR 0002](0002-new-features-are-opt-in.md) exception (a).

**Considered options:** keeping per-layer checks (they had drifted into
eight shapes and different port rules); rejecting an invalid term (it is
cosmetic, so falling back is kinder); a hostname grammar (it would reject
names that DNS and `allowedSubnets` already handle).
