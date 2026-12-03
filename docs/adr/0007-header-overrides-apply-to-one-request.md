# ADR 0007: Header overrides apply to one request only

- **Status:** Accepted
- **Date:** 2026-05-24
- **Issue/PR:** [#512](https://github.com/billchurch/webssh2/issues/512), [#522](https://github.com/billchurch/webssh2/pull/522), [#583](https://github.com/billchurch/webssh2/issues/583)

A header text or background set by a URL or form applies only to the
request that carries it. Each request's override replaces the stored one,
and a request with none clears it. Overrides are never merged across
requests, so input from one request can't carry into a later, authenticated
session. With no header configured, nothing is sent.

Related: [ADR 0001](0001-origin-allowlist-for-credential-posts.md).

**Considered options:** merging fields across requests; staging an
override for a later socket event.
