# ADR 0009: The base image is pinned by digest, and release tags follow base patches

- **Status:** Accepted
- **Date:** 2026-04-25
- **Issue/PR:** [#498](https://github.com/billchurch/webssh2/issues/498), [#499](https://github.com/billchurch/webssh2/pull/499), [#501](https://github.com/billchurch/webssh2/pull/501), [#502](https://github.com/billchurch/webssh2/pull/502), [#533](https://github.com/billchurch/webssh2/pull/533), [#534](https://github.com/billchurch/webssh2/pull/534)

`node:22-alpine` is pinned by digest. Renovate proposes digest updates of
that image as pull requests; version bumps need a person too. After a digest
update lands on `main`, `rebuild-release-tags.yml` re-publishes the latest
release's `X.Y.Z`, `X.Y` and `X` tags on the new base. It is guarded by the
bot actor, a signed commit, a digest-only diff, a defer window and a kill
switch.

**Update ([#688](https://github.com/billchurch/webssh2/issues/688)):** base
image digests are no longer auto-merged. Like every other dependency, a new
digest waits seven days (`minimumReleaseAge`) before Renovate opens its PR,
and a person reviews and merges it. A bad upstream push then has a week to be
noticed and a review before it reaches the published release tags. The
rebuild guard expects `renovate[bot]` as the actor, so after a person merges
a digest PR the rebuild runs from `workflow_dispatch` until the workflow is
adjusted.

**Update ([#689](https://github.com/billchurch/webssh2/issues/689)):** that
manual dispatch runs from `main` only. It takes nothing from `main` but the
`BASE_IMAGE` value, which must match the same strict pattern as on the
automatic path, and it respects the defer window. The signed-commit and
digest-only-diff checks judge the triggering commit, so they stay on the
automatic path. The jobs that push images run
in the `release` environment.

So the semver tags move when the base is patched; only `sha-<commit>` tags
never move. Image publishing uses three concurrency groups (main, release,
rebuild), so a queued release run can't be cancelled by another lane.

**Update ([#754](https://github.com/billchurch/webssh2/issues/754)):**
superseded in part. ADR 0015 replaces the three groups with one queued
group, so runs that write the same tags never overlap.

**Considered options:**

- A scheduled drift check in case Renovate stalls: declined, since Renovate
  is the only path for base updates.
- Auto-merging digest updates as soon as they appear: the original choice,
  replaced by the seven-day wait and review above.
- Scheduled rebuilds.
- Rebuilding older release lines.
