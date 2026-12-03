# ADR 0003: Telnet is a separate, opt-in protocol stack

- **Status:** Accepted
- **Date:** 2026-03-05
- **Issue/PR:** [#490](https://github.com/billchurch/webssh2/pull/490)

Telnet runs on raw `net.Socket` and has its own `/telnet` routes (off by
default) and its own Socket.IO server. Its option negotiation is written
in-house rather than taken from an npm library: that keeps out a dependency
and keeps full control. Like PuTTY, it offers TERMINAL-TYPE and NAWS itself.

SSH and telnet share only the browser client, which picks the mode from a
`protocol` field. The protocol service interface is the telnet-only
`TelnetProtocolService`
([#650](https://github.com/billchurch/webssh2/issues/650)).

**Considered options:** a telnet npm library; a separate client app;
NEW-ENVIRON for TERM.
