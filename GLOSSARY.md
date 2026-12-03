# Glossary

Terms used in WebSSH2's docs and decision records. The architecture
decisions are in [`docs/adr/`](docs/adr/).

**Admin theme:** a terminal theme an operator supplies through config. See
[ADR 0004](docs/adr/0004-server-theme-policy-client-colours-one-validator.md).

**Built-in theme:** a theme bundled with the client. See
[ADR 0004](docs/adr/0004-server-theme-policy-client-colours-one-validator.md).

**Header override:** a header text or background set by a single request.
See [ADR 0007](docs/adr/0007-header-overrides-apply-to-one-request.md).

**Host-key seed:** loading known host keys into the server's trust store
ahead of time.

**Opt-in feature:** a feature that is off and invisible until an operator
enables it. See [ADR 0002](docs/adr/0002-new-features-are-opt-in.md).

**Security posture warning:** a startup warning naming one active
permissive security default. See
[ADR 0002](docs/adr/0002-new-features-are-opt-in.md).

**Transport:** the Socket.IO carrier, `websocket` or `polling`. See
[ADR 0002](docs/adr/0002-new-features-are-opt-in.md) and
[ADR 0008](docs/adr/0008-sftp-binary-frames-with-backpressure.md).

**Trust store:** the server's record of accepted SSH host keys.
