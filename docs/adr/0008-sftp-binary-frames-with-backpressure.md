# ADR 0008: SFTP data travels as binary frames, with backpressure from the WebSocket buffer

- **Status:** Accepted
- **Date:** 2026-02-07
- **Issue/PR:** [#479](https://github.com/billchurch/webssh2/pull/479), [#492](https://github.com/billchurch/webssh2/issues/492)

SFTP data goes as binary Socket.IO frames instead of base64, which is about
a third smaller with no encode cost. Chunks are sent asynchronously, paced
by high and low water marks on the WebSocket's buffered bytes. This fixed
downloads that died on ping timeouts.

**Consequences:** over the polling transport (an operator choice since
[#549](https://github.com/billchurch/webssh2/issues/549)) the buffer can't be measured, so downloads have no backpressure.
This is an accepted limit, and the
[transport docs](../configuration/CONFIG-JSON.md#websocket-transport-configuration-optionstransport)
say so.

**Update (2026-12-04):** superseded in part. Downloads now wait on the same
queued-output measure as the terminal, which covers both transports: the
WebSocket's buffered bytes plus the Engine.IO packets a polling client has
not fetched. Over polling, a client that stops polling now stops the
download.
