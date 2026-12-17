# ADR 0014: Releases are signed keyless and carry build provenance

- **Status:** Accepted
- **Date:** 2026-12-05
- **Issue/PR:** [#691](https://github.com/billchurch/webssh2/issues/691), [#711](https://github.com/billchurch/webssh2/pull/711)

Release images are rebuilt in place under the same tags (ADR 0009), and the
tarball's `.sha256` is uploaded by the job that uploads the tarball, so
neither let a user tell our build from a substitute. Each job that publishes
now signs what it published, with a short-lived Sigstore certificate issued
for the workflow's GitHub OIDC token:

- The `merge` job of `docker-publish.yml` and the `rebuild-merge` job of
  `rebuild-release-tags.yml` sign each registry's multi-arch **index digest**
  with `cosign sign` (stored in the registry) and attest SLSA build
  provenance for it with `actions/attest-build-provenance`, pushed to the
  registry as well as GitHub's attestation store. Subjects are
  `index.docker.io/billchurch/webssh2` and `ghcr.io/billchurch/webssh2`.
  Both jobs call one local action, `.github/actions/sign-image`, as their
  last steps: the tags have already moved by then, so a signing failure
  fails the run (rerun the job to sign) without skipping the release notes
  or the sha-tag check.
- The `upload-assets` job of `release-please.yml` attests the tarball and
  uploads the bundle as `webssh2-X.Y.Z.tar.gz.sigstore.json`.

Only the publishing jobs get `id-token: write` and `attestations: write`; the
build jobs, which run the project's toolchain, get neither. An in-place
rebuild signs its new digest under its own workflow identity, so
verification accepts `docker-publish.yml` and `rebuild-release-tags.yml` on
`refs/tags/webssh2-server-v*` or `refs/heads/main`. The commands are in
[Verifying releases](../security/verifying-releases.md).

**Considered options:** a long-lived cosign key (a secret to guard and
rotate, and a stolen key signs anything); attestations alone (no cosign
signature for policy tools that check only that, such as Kyverno or
Connaisseur setups); cosign alone (no provenance naming the commit and
workflow). Chosen: both, keyless.

**Update ([#754](https://github.com/billchurch/webssh2/issues/754)):**
superseded in part by ADR 0015. Both jobs now sign by the index digest that
`create-index` reports at creation, and sign straight after creating the
indexes, before the release notes, so a notes failure can't leave tags
unsigned.

## Addendum: the Quay.io mirror

- **Date:** 2026-12-06
- **Issue:** [#727](https://github.com/billchurch/webssh2/issues/727)

Both workflows also publish to Quay.io, from a
`mirror-quay` job that runs after `merge` / `rebuild-merge`. It copies the
GHCR index by digest (`docker buildx imagetools create`), so the Quay.io
digest equals the GHCR one, and then calls `.github/actions/sign-image` on
the copy, as the other registries do: a cosign signature and a provenance
attestation, both pushed to Quay.io and the attestation also stored on
GitHub. Quay.io serves the OCI referrers API and accepts
`actions/attest-build-provenance` bundles (other projects already push them
there; checked on 2026-12-06 against public images on Quay.io), so no
fallback to GitHub-only attestation is needed. If Quay.io rejects it for this
repository, the job fails after the copy, and the fallback is to drop
`push-to-registry` for Quay.io: `gh attestation verify` finds the GitHub copy
by digest. The job has its
own `id-token: write` and `attestations: write` and reads GHCR with
`packages: read`.

No Quay.io secret is stored. The job logs in keyless, through Quay's robot
account federation: it asks GitHub for an OIDC token (audience `quay`),
exchanges it at `https://quay.io/oauth2/federation/robot/token` for a robot
token that lasts one hour, and logs in with that. The robot belongs to the
Quay.io organization that owns the repository (federation works only for
organization robots), has Write on that one repository, and trusts only
issuer `https://token.actions.githubusercontent.com` with subject
`repo:billchurch/webssh2:environment:release`, the default subject of a job
in the `release` environment. The robot's name is the `QUAY_ROBOT` variable
of that environment; without it the job skips. A Quay.io failure
leaves the Docker Hub and GHCR publish, already finished, untouched.

Three rules keep the mirror from weakening the rest:

- **Non-fatal.** `mirror-quay` is `continue-on-error` and ends with a
  `::warning::` when it fails. A failed run of `docker-publish` would stop
  `rebuild-release-tags`, which triggers only on a successful one, so
  otherwise base-image rebuilds (ADR 0009) would depend on Quay.io.
- **Signed by digest.** The job signs and attests the digest it copied
  (`sign-image`'s `digest` input), not whatever the Quay.io tag points at
  by then.
- **No rollback on re-run.** Before copying, every tag it would set that
  GHCR also carries must still point at that digest on GHCR; otherwise it
  refuses. A re-run of an old release's job can't move `latest`, `main`,
  `X` or `X.Y` back.
