# WebSSH2

Browser-based SSH (and optional telnet) client. The server uses `ssh2` to
proxy a WebSocket (Socket.IO) connection from an xterm.js terminal in the
browser to any SSH server. The browser client is built into the image.

- Source, docs and releases: <https://github.com/billchurch/webssh2>
- Preferred registry: `ghcr.io/billchurch/webssh2`. This Docker Hub
  repository and `quay.io/billchurch/webssh2` carry the same images and
  tags.
- Architectures: `linux/amd64`, `linux/arm64`. Base: `node:22-alpine`,
  runs as the non-root `node` user under `tini`.

## Quick start

```bash
docker run --rm -p 2222:2222 billchurch/webssh2:latest
```

Open `http://localhost:2222/ssh` and enter a host and credentials, or go
straight to a host with `http://localhost:2222/ssh/host/<host>` (HTTP Basic
Auth prompt).

## Tags

| Tag | What it is |
| --- | --- |
| `latest` | The newest release |
| `X`, `X.Y`, `X.Y.Z` | A release, by major, minor or patch (for example `6`, `6.4`, `6.4.2`). Re-published when the `node:22-alpine` base image is patched |
| `main` | The tip of the `main` branch: for testing, changes often |
| `sha-<short>` | A build of one commit; a rebuild of that commit moves it. Pin a digest for an image that never changes |

Pin a patch tag or, better, a digest in production. Images are signed with
cosign and carry build provenance: see
[Verifying releases](https://github.com/billchurch/webssh2/blob/main/docs/security/verifying-releases.md).

## Configuration

Configure with `WEBSSH2_*` environment variables (they override a mounted
`config.json`). The image listens on `0.0.0.0:2222`.

```bash
docker run -d --name webssh2 -p 2222:2222 \
  -e WEBSSH2_SSH_HOST=ssh.example.com \
  -e WEBSSH2_SSH_ALLOWED_SUBNETS=10.0.0.0/8 \
  -e WEBSSH2_SESSION_SECRET="$(openssl rand -hex 32)" \
  -e WEBSSH2_HTTP_TRUST_PROXY=10.0.0.5 \
  -v webssh2-data:/data \
  billchurch/webssh2:latest
```

`-p 2222:2222` listens on every interface. Behind a reverse proxy, let only
the proxy reach the port: use `-p 127.0.0.1:2222:2222` when the proxy runs
on the same host, or firewall it otherwise.

Common settings:

| Variable | Purpose |
| --- | --- |
| `WEBSSH2_SSH_HOST`, `WEBSSH2_SSH_PORT` | Default SSH target |
| `WEBSSH2_SSH_ALLOWED_SUBNETS` | CIDRs the server may connect to (recommended) |
| `WEBSSH2_SSH_BASIC_AUTH_ALLOWED_HOSTS` | Targets that Basic Auth on `/ssh/host/:host` may auto-connect to |
| `WEBSSH2_SESSION_SECRET` | Session cookie secret; set a fixed value when running more than one replica |
| `WEBSSH2_HTTP_TRUST_PROXY` | Your reverse proxy's address, so `X-Forwarded-*` is trusted |
| `WEBSSH2_HTTP_ORIGINS` | Origins allowed to open the WebSocket |
| `WEBSSH2_AUTH_ALLOWED` | Allowed SSH auth methods, such as `password,publickey` |
| `WEBSSH2_SSH_ALGORITHMS_PRESET` | Algorithm preset: `modern`, `legacy`, `strict`, `cnsa1` or `strongest-first` |
| `WEBSSH2_OPTIONS_ALLOW_REPLAY` | Credential replay menu item; off by default |
| `WEBSSH2_SSH_HOSTKEY_ENABLED` | Host key verification (store in `/data/hostkeys.db`) |
| `WEBSSH2_TELNET_ENABLED` | Optional telnet at `/telnet` |
| `WEBSSH2_LOGGING_LEVEL` | Log level: `debug`, `info`, `warn` or `error` |

Full list:
[Environment variables](https://github.com/billchurch/webssh2/blob/main/docs/configuration/ENVIRONMENT-VARIABLES.md).
A mounted config file goes to `/srv/webssh2/config.json`.

Mount a volume at `/data` to keep the host key store across container
restarts and upgrades; without one, it is lost on `docker rm`.

## Running it safely

WebSSH2 serves plain HTTP. Put it behind a TLS reverse proxy (see the
[nginx example](https://github.com/billchurch/webssh2/tree/main/examples/nginx)),
restrict targets with `WEBSSH2_SSH_ALLOWED_SUBNETS`, and read the
[security notes](https://github.com/billchurch/webssh2/blob/main/SECURITY.md)
and the [release notes](https://github.com/billchurch/webssh2/releases)
before upgrading.

## More

- [Docker guide](https://github.com/billchurch/webssh2/blob/main/docs/getting-started/DOCKER.md)
- [Authentication and SSO](https://github.com/billchurch/webssh2/blob/main/docs/features/AUTHENTICATION.md)
- [Issues](https://github.com/billchurch/webssh2/issues)

License: MIT
