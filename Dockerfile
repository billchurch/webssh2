# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

# The "22-alpine" tag is intentional alongside the digest: Renovate's
# matchCurrentValue rule keys on it to gate digest-only auto-merges
# (see .github/renovate.json). Docker resolves the pull via the digest;
# the tag is documentation + Renovate metadata. The Sonar rule
# docker:S8431 is suppressed for this file in sonar-project.properties.
ARG BASE_IMAGE=node:22-alpine@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914

# =============================================================================
# Stage 1: Dependencies
# Purpose: Install and cache all dependencies with BuildKit cache mounts
# This stage is optimized for layer caching and reuse
# =============================================================================
FROM ${BASE_IMAGE} AS deps
WORKDIR /srv/webssh2

# Install dependencies with cache mount for faster rebuilds
# Cache mount persists npm cache between builds. client/package.json is the
# browser client's npm workspace: its build tooling is installed here for the
# builder stage and never reaches the runtime image.
COPY package.json package-lock.json ./
COPY client/package.json ./client/
COPY scripts ./scripts

# Lifecycle scripts are skipped so a compromised dependency cannot execute
# arbitrary code during the build. The repo has no install-time lifecycle
# script of its own. Optional dependencies stay in this stage: the client
# build (Vite/Rolldown, Tailwind, Lightning CSS) loads its native binding from
# a per-platform optional package. The runtime stage prunes them again.
#
# better-sqlite3 is the only runtime-critical native module (host-key store).
# Its install script would run prebuild-install, which downloads a prebuilt
# better_sqlite3.node from GitHub with no checksum the lockfile covers. So it
# is compiled here from its own npm tarball (SQLite's amalgamation ships in
# it, covered by the lockfile's integrity hash) against the base image's Node
# headers in /usr/local/include/node (nodedir), so node-gyp downloads nothing.
# Each arch builds on its own runner. The toolchain stays in this stage; the
# runtime stage copies only node_modules. The obj.target test fails the
# build if the module came from a prebuilt rather than this compile; then the
# build directory is trimmed to the one addon (as a prebuilt would ship it)
# and loaded once.
RUN --mount=type=cache,target=/root/.npm \
    apk add --no-cache g++ make python3 \
  && npm ci --audit=false --fund=false --ignore-scripts \
  && npm_config_build_from_source=true npm_config_nodedir=/usr/local \
       npm rebuild better-sqlite3 \
  && test -d node_modules/better-sqlite3/build/Release/obj.target \
  && mv node_modules/better-sqlite3/build/Release/better_sqlite3.node /tmp/ \
  && rm -rf node_modules/better-sqlite3/build \
  && mkdir -p node_modules/better-sqlite3/build/Release \
  && mv /tmp/better_sqlite3.node node_modules/better-sqlite3/build/Release/ \
  && node -e "new (require('better-sqlite3'))(':memory:').close()"


# =============================================================================
# Stage 2: Builder
# Purpose: Build the browser client and compile the server
# Uses dependencies from deps stage to avoid reinstalling
# =============================================================================
FROM ${BASE_IMAGE} AS builder
WORKDIR /srv/webssh2

ENV NODE_ENV=development

# The client banner carries the commit sha and date. The build context has no
# .git, so CI passes them in (build args reach RUN as environment variables);
# client/client/src/build-info.mjs validates both and falls back to fixed
# defaults when they are empty.
ARG GIT_SHA=""
ARG GIT_COMMIT_DATE=""

# Copy node_modules from deps stage (the client workspace keeps the packages
# whose versions differ from the root's in its own node_modules)
COPY --from=deps /srv/webssh2/node_modules ./node_modules
COPY --from=deps /srv/webssh2/client/node_modules ./client/node_modules
COPY package.json package-lock.json ./
COPY scripts ./scripts

# Copy source code and build: the client into dist/public, then the server
COPY tsconfig.json tsconfig.build.json ./
COPY types ./types
COPY app ./app
COPY index.ts ./
COPY client ./client

RUN npm run build


# =============================================================================
# Stage 3: Runtime
# Purpose: Minimal production image with only runtime dependencies
# Includes tini for proper init system (signal handling, zombie reaping)
# =============================================================================
FROM ${BASE_IMAGE} AS runtime
WORKDIR /srv/webssh2

# Install tini for proper signal handling and zombie process reaping, and
# upgrade the bundled npm CLI. node:22-alpine ships npm 10.x whose vendored
# tar/sigstore/brace-expansion carry CVEs (incl. CVE-2026-59873, CRITICAL)
# that are only fixed in npm >= 11.18.0 and will never be backported to 10.x,
# so waiting on base-image digest bumps cannot clear them. npm must remain in
# the runtime image for the operator host-key CLI (npm run hostkeys:prod).
# Pinned exact per supply-chain policy; bump deliberately. The tarball is
# fetched with npm pack and checked against its recorded SHA-256 (the
# registry's sha512 integrity for the same file matches) before it is
# installed, so a changed tarball fails the build. To bump: change both ARGs
# (npm pack npm@<version>, then sha256sum the .tgz).
# ca-certificates-bundle is upgraded so the system trust store tracks Alpine's
# latest CA bundle between base-image digest bumps. busybox, busybox-binsh,
# ssl_client, libcrypto3 and libssl3 are upgraded from Alpine's repos for HIGH
# CVEs that the newest node:22-alpine digest does not yet carry fixes for
# (SECURITY.md → "Base-image and bundled-npm tar findings (2026-12-02)").
ARG NPM_VERSION=11.21.2
ARG NPM_SHA256=8ad8563b81e71b90ef405b140bccf3ba9b5e7884ab210bd49ee4e2f4bc6f61f5
RUN apk add --no-cache tini \
  && apk upgrade --no-cache ca-certificates-bundle \
       busybox busybox-binsh ssl_client libcrypto3 libssl3 \
  && npm pack "npm@${NPM_VERSION}" --pack-destination /tmp \
  && echo "${NPM_SHA256}  /tmp/npm-${NPM_VERSION}.tgz" | sha256sum -c - \
  && npm install -g --ignore-scripts "/tmp/npm-${NPM_VERSION}.tgz" \
  && rm "/tmp/npm-${NPM_VERSION}.tgz" \
  && npm cache clean --force

ENV NODE_ENV=production \
    PORT=2222 \
    WEBSSH2_LISTEN_IP=0.0.0.0 \
    WEBSSH2_LISTEN_PORT=2222

# Copy package files for runtime
COPY package.json package-lock.json ./
COPY scripts ./scripts

# Install only production dependencies with cache mount
# Using npm ci ensures we only get prod deps without the space overhead
# of copying all deps then pruning. The prune drops the client workspace's
# build tooling (all devDependencies) but leaves its scope directories behind
# empty, so those are removed too. The loop fails the build if any of the
# client's main build packages survives the prune.
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=bind,from=deps,source=/srv/webssh2/node_modules,target=/tmp/node_modules \
    cp -R /tmp/node_modules . \
  && npm prune --omit=dev --omit=optional \
  && find node_modules -mindepth 1 -maxdepth 1 -type d -name '@*' -empty -delete \
  && for p in @webssh2/client vite rolldown solid-js @xterm/xterm tailwindcss; do \
       if [ -e "node_modules/$p" ]; then \
         echo "client build tooling reached the runtime image: $p" >&2; exit 1; \
       fi; \
     done \
  && npm cache clean --force

# Copy compiled application from builder
COPY --from=builder /srv/webssh2/dist ./dist

# Copy essential documentation (smaller than copying all .md files)
COPY LICENSE README.md ./

# Create /data and hand it to the runtime user so the host-key-seed CLI
# (npm run hostkeys:prod) can write hostkeys.db there. Operators are expected
# to bind-mount or named-volume /data; without a mount the data lives in the
# container's writable layer and is destroyed on `docker rm`. No VOLUME
# directive: anonymous-volume silent data loss (on `docker rm`) is a worse
# failure mode than container-fs loss, and we want the missing-mount case to
# be an obvious operator mistake rather than a silent Docker "fix."
RUN mkdir -p /data && chown node:node /data

# Run as non-root user for security
USER node

EXPOSE 2222

# Use tini as init system for proper signal handling
ENTRYPOINT ["/sbin/tini", "--"]

# Start application. --expose-gc lets the memory backstop force a full
# garbage collection when it refuses work with nothing left to shed
# (app/services/memory-backstop.ts); without it a slower fallback is used.
CMD ["node", "--expose-gc", "dist/index.js"]
