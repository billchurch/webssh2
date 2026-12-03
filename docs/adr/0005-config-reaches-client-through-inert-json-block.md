# ADR 0005: Config reaches the client only through an inert JSON block

- **Status:** Accepted
- **Date:** 2026-06-17
- **Issue/PR:** [#546](https://github.com/billchurch/webssh2/issues/546), [#551](https://github.com/billchurch/webssh2/pull/551), [#597](https://github.com/billchurch/webssh2/pull/597)

The server serializes the client config once, with one escaping function,
into `<script type="application/json">`. Nothing else crosses from server
to client in the HTML.

The legacy `window.webssh2Config` inline script was dropped in a major
release ([#597](https://github.com/billchurch/webssh2/pull/597)). That makes a strict `script-src` possible
([ADR 0006](0006-strict-csp-ships-report-only.md)).
