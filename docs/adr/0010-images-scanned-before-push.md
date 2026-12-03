# ADR 0010: Images are scanned before they're pushed, building twice on purpose

- **Status:** Accepted
- **Date:** 2026-04-25
- **Issue/PR:** [#500](https://github.com/billchurch/webssh2/pull/500)

Every image is built, scanned with Trivy (fixable CRITICAL and HIGH), and
smoke-tested before anything is pushed. This runs on PRs (the required
`docker-image-scan` check) and at publish. Publishing therefore builds
twice.

**Considered options:** a single build that loads and pushes in one step.
Rejected, because it publishes before the scan.
