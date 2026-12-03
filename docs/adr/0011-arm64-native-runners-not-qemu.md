# ADR 0011: arm64 images are built on native runners, not QEMU

- **Status:** Accepted
- **Date:** 2026-06-01
- **Issue/PR:** commit [d504a14](https://github.com/billchurch/webssh2/commit/d504a1416269694e7664562121b4fade4d0e10dc), commit [5a59316](https://github.com/billchurch/webssh2/commit/5a593162dcdc020a4dddb2123a91468bc5debecd)

QEMU binfmt from `:latest` crashed Node during arm64 builds. Each
architecture now builds, scans and smoke-tests on its own runner
(`ubuntu-24.04`, `ubuntu-24.04-arm`) and pushes by digest. A merge step
then creates the multi-arch manifest in both registries.

**Consequences:**

- The free arm runners are available only while the repo is public. If
  they go away, fall back to QEMU with a pinned binfmt and keep shipping
  arm64.
- The image owner name equals a secret value, so job outputs that contain
  it are scrubbed. Image refs are therefore computed in the jobs that use
  them.
