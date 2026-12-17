# ADR 0015: Image publish runs are serialised, and sign and mirror by digest

- **Status:** Accepted
- **Date:** 2026-12-16
- **Issue/PR:** [#754](https://github.com/billchurch/webssh2/issues/754), [#755](https://github.com/billchurch/webssh2/pull/755)

`docker-publish.yml` and `rebuild-release-tags.yml` write overlapping tags:
`main` (push and release runs), the semver tags and `latest` (release runs,
release-tag dispatches and rebuilds) and `sha-<commit>`. They ran in three
concurrency groups (ADR 0009), so two runs could write the same tag at
once, and a job that later looked a tag up (to sign it, mirror it or note
its digest in the release) could get the other run's image.

- **One group, queued.** Every run of both workflows joins the
  `image-publish` group with `queue: max` and `cancel-in-progress: false`.
  Runs that write tags never overlap. The groups were split because, with
  GitHub's default single pending slot, a newer run cancels the pending
  one, which starved the v5.0.1 release run. `queue: max` keeps up to 100
  pending runs, so a pending release is no longer cancelled. The cost: a
  release run now waits for any publish run queued before it, builds
  included, so every job carries a `timeout-minutes`: a hung call can't
  hold the queue for GitHub's 6-hour default. Re-running a job of an older run is not a new run and can
  still move tags back; `mirror-image` refuses when GHCR has moved on, and
  the rest is left to whoever re-runs it.
- **Digests from creation.** The `create-index` local action takes each
  index's digest from buildx's own report of what it created
  (`imagetools create --metadata-file`), never from a tag. It then checks
  the index by that digest: its children must be exactly the two build
  results' children, that is one `linux/amd64` and one `linux/arm64` image,
  each from its own build, plus the BuildKit provenance attestation
  manifests that reference those images. Every tag must also name it.
  Signing (`sign-image`, which now takes only a digest), the release notes
  and comments, and the Quay.io mirror all use that digest.
- **Sign first.** Signing now comes straight after the indexes are
  created, before the release notes (`merge`) and before the sha-tag check
  and the release comment (`rebuild-merge`). A later failure can't leave
  moved tags unsigned, and a re-run repairs the notes. The rebuild's
  `rebuild-sha` marker, which makes the next guard skip, is written only
  after signing. This replaces ADR 0014's "signing last" order.
- **No release metadata on a push.** A push to `main` whose commit carries
  a release tag used to take semver tags without the published-Release
  check that a dispatch makes; a failed notes edit then left those tags
  live but unsigned. Push runs now never write semver tags: the release
  event, or a release-tag dispatch, does.
- **The scan policy tracks `main`.** Both workflows scan with `main`'s
  `.trivyignore.yaml`, a release-tag rebuild included. Whether an image
  may ship with a known CVE is decided now, not when the release was cut:
  a release's own copy may predate the file (and fail on CVEs `main` has
  already assessed) or still suppress a CVE that `main` has since stopped
  accepting. Each suppression's assessment is in `SECURITY.md`.
  `docker-publish` checks out `ref: main`. The rebuild's checkout is
  already `main`'s head (`GITHUB_SHA` of a `workflow_run`, or of a
  dispatch, which its guard allows only from `main`).

**Considered options:** keeping event-scoped groups and only signing by
digest (signatures would be right, but `main` or a semver tag could still
end on an older run's image); a release tag's own scan policy for its
rebuild (rejected above); giving push runs the published-Release check
instead of dropping their semver tags (two paths would then publish a
release, and the release event already does it).
