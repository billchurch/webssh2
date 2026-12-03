# ADR 0012: The image owns `/data` but declares no `VOLUME`

- **Status:** Accepted
- **Date:** 2026-05-24
- **Issue/PR:** [#527](https://github.com/billchurch/webssh2/issues/527), [#529](https://github.com/billchurch/webssh2/pull/529)

The Dockerfile creates `/data` and gives it to `node` before `USER node`.
It declares no `VOLUME`, because an anonymous volume silently loses seeded
host keys on `docker rm`. The compose example uses a named volume, since a
bind mount is created as root.
