# ADR 0006: The strict CSP ships in report-only mode by default

- **Status:** Accepted
- **Date:** 2026-06-17
- **Issue/PR:** [#546](https://github.com/billchurch/webssh2/issues/546), [#551](https://github.com/billchurch/webssh2/pull/551)

`script-src 'self'` has no `unsafe-inline`. It sits behind `csp.mode`
(`off` | `report-only` | `enforce`), which defaults to `report-only`
([ADR 0002](0002-new-features-are-opt-in.md)). `connect-src` is never built
from wildcard CORS origins; concrete origins are translated into CSP
sources.

The report endpoint is always registered at a fixed path and needs no
login, so it has a small body limit and rate limits on requests and
logging.

**Consequences:** since [ADR 0005](0005-config-reaches-client-through-inert-json-block.md),
the bundled client works under `enforce`. The default moves to `enforce`
only in a future major release.

**Considered options:** copying `http.origins` straight into
`connect-src`; `enforce` as the default now.
