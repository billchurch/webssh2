# WebSSH2 + LinuxServer Nginx Example

This folder demonstrates how to front the published `ghcr.io/billchurch/webssh2` container with LinuxServer.io's hardened Nginx image. It is intended for local testing on `https://localhost`. No TLS key ships with it: the stack generates its own self-signed pair the first time it starts, so every checkout has a different key.

## Contents

- `docker-compose.yml` — three services on a private bridge network: `certgen` (a one-shot init that creates the TLS pair if it is missing), `webssh2`, and `nginx`, which starts once `certgen` has finished.
- `nginx.conf` — the proxy's default virtual host: it terminates TLS, enables HTTP/1.1 + WebSocket upgrades, and forwards requests to the WebSSH2 container listening on port `2222`.
- `gen-cert.sh` — writes `certs/fullchain.pem` and `certs/privkey.pem`, a self-signed certificate and RSA 2048 key for `localhost` with SAN entries for `localhost` and `127.0.0.1`, valid for 365 days. The certificate is a leaf (`CA:FALSE`), never a CA. The script does nothing when both files already exist, and stops with an error if only one does, so it never replaces a certificate you put there.
- `certs/` — where the generated pair lives. Git ignores everything in it (and any `*.pem` in this folder), so the key is never committed.

## Prerequisites

- Docker Engine 24+ with Compose V2 (`docker compose`) enabled.
- A recent clone of this repository to provide the example files.
- Optional: add the generated `certs/fullchain.pem` to your local trust store to avoid browser warnings when testing. Remove it from the trust store when you are done; anyone who can read `certs/privkey.pem` can impersonate `localhost` to that machine.

## Running the stack

```bash
cd examples/nginx
# stop any prior stack so bind mounts refresh
docker compose down
# generate the TLS pair (first run only), then launch WebSSH2 + Nginx
PUID=$(id -u) PGID=$(id -g) docker compose up -d
```

On the first run the `certgen` service prints `gen-cert: wrote a new self-signed pair for localhost`; on later runs it leaves the existing pair alone. It uses the `openssl` already in the Nginx image and needs no network access.

The `PUID`/`PGID` variables default to `1000`. Set them on the CLI (as shown) so the generated files belong to your user. On Linux this matters: `certgen` runs as `PUID:PGID`, and if that user can't write to `certs/` it fails and `nginx` doesn't start. After the containers are healthy, browse to `https://localhost/ssh`. Because TLS is self-signed, accept the warning or import `certs/fullchain.pem` into your trust store. To check the chain from the command line:

```bash
curl --cacert certs/fullchain.pem https://localhost/ssh
```

If you have `openssl` on the host, you can run `./gen-cert.sh` yourself instead; the compose stack then uses that pair.

## Customization tips

- **Certificates**: To use real certificates, put them in `certs/` as `fullchain.pem` and `privkey.pem`; `certgen` keeps any pair it finds. To get a fresh self-signed pair, for example after the generated one expires (after 365 days), delete both files and start the stack again. Never commit a private key.
- **Origins**: Update `WEBSSH2_HTTP_ORIGINS` in `docker-compose.yml` so it matches the external scheme/host exactly (`https://your-domain.example`).
- **Trusted proxies**: Adjust `WEBSSH2_SSO_TRUSTED_PROXIES` to include the IPs of any reverse proxies that will inject SSO headers.
- **Ports**: Change the `ports` mapping under the `nginx` service if you need to expose a different host port (e.g., `8443:443`).
- **Nginx image version**: Both `certgen` and `nginx` use the same LinuxServer image, pinned as `tag@sha256:digest` so every run gets exactly the image that was tested (currently `1.30.8-r0-ls387`). `ghcr.io/billchurch/webssh2:latest` is deliberately not pinned: the example tracks WebSSH2's own latest release. To bump the nginx image:
  1. Pick a release from [linuxserver/docker-nginx releases](https://github.com/linuxserver/docker-nginx/releases) that is at least 7 days old (this repository's supply-chain quarantine).
  2. Get its multi-arch digest from the registry: `docker buildx imagetools inspect ghcr.io/linuxserver/nginx:<tag>` (the `Digest:` line of the index).
  3. Replace the `image:` line of **both** services with `ghcr.io/linuxserver/nginx:<tag>@sha256:<digest>`, then run `docker compose pull && docker compose up -d` and check `https://localhost/ssh`.

## Earlier versions of this example

Until December 2026 this folder shipped a fixed `fullchain.pem` / `privkey.pem` pair. That key was published with the repository and is withdrawn; see `SECURITY.md`. Its certificate was a CA certificate: if you ever added it to a trust store, remove it (SHA-256 fingerprint `1C:1F:84:BD:…:53:E2:58:36`). If you still use those files anywhere, delete them and let the stack generate a new pair.

## Tear down

Stop and remove the containers when finished:

```bash
docker compose down
```

Volumes are not persisted, but the generated pair stays in `certs/` for the next run.
