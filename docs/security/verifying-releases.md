# Verifying releases

Every image the publish workflows push, and every release tarball, carries a
signature made in GitHub Actions with a short-lived Sigstore certificate. The
certificate names the workflow file and the git ref that ran it, so a
verifier can tell an image or tarball this repository built from one that
was substituted after the fact. See
[ADR 0014](../adr/0014-keyless-signatures-and-provenance-for-releases.md)
for the design.

What is signed:

| Artifact | Signature | Provenance (SLSA v1) |
| --- | --- | --- |
| Images on Docker Hub, GHCR and Quay.io (multi-arch index digest) | cosign, stored in the registry | GitHub attestation, also pushed to the registry |
| Release tarball `webssh2-X.Y.Z.tar.gz` | inside the attestation bundle | GitHub attestation, and the `webssh2-X.Y.Z.tar.gz.sigstore.json` release asset |

Releases published before this was introduced are not signed; an image is
signed from its first publish or base-image rebuild after that.

You need the [GitHub CLI](https://cli.github.com/) (`gh` 2.49 or later) for
the attestations, and [cosign](https://docs.sigstore.dev/cosign/system_config/installation/)
3.x for the image signatures. Neither needs a key: both check the certificate
against the Sigstore roots.

## Which workflows sign what

Images are pushed, and so signed, by two workflows:

- `docker-publish.yml`: on a published release its ref is
  `refs/tags/webssh2-server-vX.Y.Z`; on a push to `main` or a manual run it
  is `refs/heads/main`.
- `rebuild-release-tags.yml`: rebuilds the newest release's tags in place on
  a new base image ([ADR 0009](../adr/0009-base-image-pinned-release-tags-follow-patches.md)),
  so the same tag can move to a new digest. Its ref is `refs/heads/main`.

The tarball is built and attested by `release-please.yml` on
`refs/heads/main`.

The commands below accept exactly those identities. The image identity, used
by every image command:

```bash
IMAGE_IDENTITY='^https://github\.com/billchurch/webssh2/\.github/workflows/(docker-publish|rebuild-release-tags)\.yml@refs/(heads/main|tags/webssh2-server-v[0-9]+\.[0-9]+\.[0-9]+)$'
ISSUER='https://token.actions.githubusercontent.com'
```

## Images

Pin the digest you verified, not the tag: a tag can move (a base-image
rebuild moves the release tags), a digest cannot.

```bash
IMAGE=docker.io/billchurch/webssh2:X.Y.Z
# or ghcr.io/billchurch/webssh2:X.Y.Z, or quay.io/billchurch/webssh2:X.Y.Z

# The cosign signature
cosign verify \
  --certificate-identity-regexp "$IMAGE_IDENTITY" \
  --certificate-oidc-issuer "$ISSUER" \
  "$IMAGE"

# The build provenance attestation
gh attestation verify "oci://${IMAGE}" \
  --repo billchurch/webssh2 \
  --cert-identity-regex "$IMAGE_IDENTITY" \
  --cert-oidc-issuer "$ISSUER"
```

`cosign verify` prints the verified digest; deploy that digest from the
registry you verified, for example `billchurch/webssh2@sha256:<digest>`
(Docker Hub), `ghcr.io/billchurch/webssh2@sha256:<digest>` or
`quay.io/billchurch/webssh2@sha256:<digest>`. `gh attestation verify` reads the
attestation from GitHub; add `--bundle-from-oci` to read the copy stored in
the registry instead.

The Quay.io copy has the same digest as the GHCR index it was copied from,
is signed and attested by the same workflow, and verifies with the same
`IMAGE_IDENTITY`.

To accept only a release build, not a `main` build or a rebuild, use the
exact identity of that release:

```bash
cosign verify \
  --certificate-identity 'https://github.com/billchurch/webssh2/.github/workflows/docker-publish.yml@refs/tags/webssh2-server-vX.Y.Z' \
  --certificate-oidc-issuer "$ISSUER" \
  docker.io/billchurch/webssh2:X.Y.Z
```

After a base-image rebuild the release tag points at the rebuilt image,
which `rebuild-release-tags.yml` signed; after a manual re-publish of a
release (a `docker-publish` run dispatched with `release_tag`) it points at
an image signed on `refs/heads/main`. This stricter check fails on both by
design; the `IMAGE_IDENTITY` check above accepts them.

`IMAGE_IDENTITY` accepts release tags of the form `webssh2-server-vX.Y.Z`
only, the only form this project releases under; a pre-release suffix would
not verify.

## Release tarball

Download the tarball and, for offline checks, its bundle:

```bash
TAG=webssh2-server-vX.Y.Z
ASSET=webssh2-X.Y.Z.tar.gz
gh release download "$TAG" --repo billchurch/webssh2 \
  --pattern "$ASSET" --pattern "${ASSET}.sigstore.json"

TARBALL_IDENTITY='https://github.com/billchurch/webssh2/.github/workflows/release-please.yml@refs/heads/main'

# Against GitHub's attestation store
gh attestation verify "$ASSET" \
  --repo billchurch/webssh2 \
  --cert-identity "$TARBALL_IDENTITY" \
  --cert-oidc-issuer "$ISSUER"

# Or offline, against the bundle from the release
gh attestation verify "$ASSET" \
  --repo billchurch/webssh2 \
  --bundle "${ASSET}.sigstore.json" \
  --cert-identity "$TARBALL_IDENTITY" \
  --cert-oidc-issuer "$ISSUER"

# The same bundle with cosign
cosign verify-blob-attestation \
  --bundle "${ASSET}.sigstore.json" \
  --new-bundle-format \
  --type slsaprovenance1 \
  --certificate-identity "$TARBALL_IDENTITY" \
  --certificate-oidc-issuer "$ISSUER" \
  "$ASSET"
```

The `.sha256` asset is uploaded by the same job as the tarball, so it only
detects corruption; the attestation is what detects substitution.
