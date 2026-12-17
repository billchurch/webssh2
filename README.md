# WebSSH2 - Web SSH Client

![GitHub package.json version](https://img.shields.io/github/package-json/v/billchurch/webssh2)
 ![Docker Pulls](https://img.shields.io/docker/pulls/billchurch/webssh2)
 [![Contributors Guide](https://img.shields.io/badge/Contributors-Guide-blue?logo=github)](./docs/development/CONTRIBUTING.md)

![Orthrus Mascot](docs/images/orthrus2.png)

WebSSH2 is an HTML5 web-based terminal emulator and SSH client with optional telnet support. It uses SSH2 as a client on a host to proxy a Websocket / Socket.io connection to an SSH2 server.

![WebSSH2 Screenshot](docs/images/Screenshot_sm.png)

## Sponsors

WebSSH2 development is supported by [Tailwind Resource Group](https://tailwindrg.com), an engineering-led IT services firm specializing in application delivery, zero trust security, and identity for federal and commercial customers.

## Compatibility

The browser client is built from the `client/` workspace in this repository, in the same commit as the server, and `npm run build` builds both. The Docker images (`ghcr.io/billchurch/webssh2`, `docker.io/billchurch/webssh2`, `quay.io/webssh2/webssh2`) and the release tarball attached to each [GitHub release](https://github.com/billchurch/webssh2/releases) (`webssh2-server-vX.Y.Z`) always carry the matching client, so there is no separate client version to track.

Releases up to 6.1.0 shipped the client from the separate [`webssh2_client`](https://github.com/billchurch/webssh2_client) npm package (that repository is now archived and read-only):

| Server (`webssh2`) | Client (`webssh2_client`) | Notes |
| --- | --- | --- |
| 6.0.x–6.1.x | 6.0.0 | Client reads only the JSON config block ([#588](https://github.com/billchurch/webssh2/issues/588)) |
| 5.x | ^4.0.0 | `headerStyle` / `header.color` removed ([webssh2_client#102](https://github.com/billchurch/webssh2_client/issues/102)) |
| 4.x | ^3.x | Theming UI support (3.7.0+) |

## Post-quantum readiness

NSA has [advised an immediate move to post-quantum cryptography](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/). The browser connection to WebSSH2 can be post-quantum today, at your TLS reverse proxy ([nginx example](examples/nginx/README.md#tls-profiles)). The SSH connection can't yet: the `ssh2` library has no ML-KEM key exchange ([#676](https://github.com/billchurch/webssh2/issues/676)). WebSSH2 negotiates the strongest algorithms both ends support, falls back only as far as the server forces, and gives you the controls to go further, such as the `cnsa1` preset.

See [Post-quantum readiness](docs/security/post-quantum.md) for what to do now.

## Upgrading: credential replay is now off by default

> [!IMPORTANT]
> Releases after 6.3.0 set `options.allowReplay` to `false`. Before, it was
> `true`. Credential replay is the **Credentials** menu item: the server types
> the user's SSH password into the terminal, for prompts such as `sudo`.
>
> **Who is affected:** deployments that rely on replay. This includes SSO and
> PUA setups, such as BIG-IP APM WebSSO, that post an ephemeral per-user
> password and use replay for `sudo` or step-up prompts. After upgrading,
> those users no longer see the **Credentials** menu item.
>
> **Fix:** set `WEBSSH2_OPTIONS_ALLOW_REPLAY=true`, or
> `"options": { "allowReplay": true }` in `config.json`.
>
> Replay sends only a password the user supplied for the current connection
> (their login form, their own or their SSO's `POST`, or Basic Auth). It never
> sends the server-configured `user.password`. See
> [Credential Replay](docs/configuration/CONFIG-JSON.md#credential-replay-optionsallowreplay).

## Quick Start

### Requirements

- Node.js 22 LTS (Jod) or later

### Installation

```bash
# Clone repository
git clone https://github.com/billchurch/webssh2.git
cd webssh2

# Install dependencies
npm install --production

# Start server
npm start
```

Access WebSSH2 at: `http://localhost:2222/ssh` (or `http://localhost:2222/telnet` if telnet is enabled)

### Official Containers

- Preferred registry: `ghcr.io/billchurch/webssh2`
- Docker Hub mirror: `docker.io/billchurch/webssh2`
- Quay.io mirror: `quay.io/webssh2/webssh2` (same digests and tags,
  signed by the same workflow; no anonymous pull rate limit)
- Architectures: `linux/amd64`, `linux/arm64`

Pull the latest build from GitHub Container Registry:

```bash
docker pull ghcr.io/billchurch/webssh2:latest
```

Run the container exposing the default port:

```bash
docker run --rm -p 2222:2222 ghcr.io/billchurch/webssh2:latest
```

To pin to a specific release, use its version as the tag: release
`webssh2-server-vX.Y.Z` is `X.Y.Z` (see
[Releases](https://github.com/billchurch/webssh2/releases) for the current one):

```bash
docker run --rm -p 2222:2222 \
  ghcr.io/billchurch/webssh2:X.Y.Z
```

The same tags are available on Docker Hub if you prefer the legacy namespace:

```bash
docker run --rm -p 2222:2222 docker.io/billchurch/webssh2:X.Y.Z
```

The same tags are available on Quay.io, which has no anonymous pull rate limit:

```bash
docker run --rm -p 2222:2222 quay.io/webssh2/webssh2:X.Y.Z
```

## Configuration

WebSSH2 prefers environment variables for configuration (following 12-factor app principles):

```bash
# Basic configuration
export WEBSSH2_LISTEN_PORT=2222
export WEBSSH2_SSH_HOST=ssh.example.com
export WEBSSH2_HEADER_TEXT="My WebSSH2"
# Allow only password and keyboard-interactive authentication methods (default allows all)
export WEBSSH2_AUTH_ALLOWED=password,keyboard-interactive

npm start
```

For detailed configuration options, see [Configuration Documentation](./docs/configuration/).

## Common Examples

### Connect to a specific host using HTTP Basic Auth

```bash
http://localhost:2222/ssh/host/192.168.1.100
```

### Custom port and terminal using interactive modal auth

```bash
http://localhost:2222/ssh?port=2244&sshterm=xterm-256color
```

### Docker with environment variables

```bash
docker run --rm -it \
  -p 2222:2222 \
  -e WEBSSH2_SSH_HOST=ssh.example.com \
  -e WEBSSH2_SSH_ALGORITHMS_PRESET=modern \
  -e WEBSSH2_AUTH_ALLOWED=password,publickey \
  ghcr.io/billchurch/webssh2:latest
```

Need a mirror instead? Use `docker.io/billchurch/webssh2:latest` (Docker Hub) or
`quay.io/webssh2/webssh2:latest` (Quay.io).

## Documentation

### Getting Started

- [**Quick Start Guide**](./docs/getting-started/QUICK-START.md) - Get up and running in 5 minutes
- [Installation Guide](./docs/getting-started/INSTALLATION.md) - Detailed installation instructions
- [Docker Setup](./docs/getting-started/DOCKER.md) - Docker and Kubernetes deployment
- [Migration Guide](./docs/getting-started/MIGRATION.md) - Upgrading from older versions

### Configuration Documentation

- [Configuration Overview](./docs/configuration/OVERVIEW.md) - Configuration methods and priority
- [Environment Variables](./docs/configuration/ENVIRONMENT-VARIABLES.md) - Complete environment variable reference
- [URL Parameters](./docs/configuration/URL-PARAMETERS.md) - Query string parameters

### Feature Documentation

- [Authentication Methods](./docs/features/AUTHENTICATION.md) - Password, key-based, and SSO
- [Private Key Authentication](./docs/features/PRIVATE-KEYS.md) - SSH key setup and usage
- [Exec Channel](./docs/features/EXEC-CHANNEL.md) - Non-interactive command execution
- [Environment Forwarding](./docs/features/ENVIRONMENT-FORWARDING.md) - Pass environment variables
- [Host Key Verification](#host-key-verification) - MITM protection and key management
- [Telnet Support](#telnet-support) - Optional telnet for legacy devices

### Development

- [Contributing Guide](./docs/development/CONTRIBUTING.md) - How to contribute
- [Development Setup](./docs/development/SETUP.md) - Setting up development environment
- [API Documentation](./docs/api/) - WebSocket and REST APIs

### Release Artifacts

- [Build & Packaging Guide](./docs/BUILD.md) - Reproducible release flow and manifest format
- [Container Integration](./docs/CONTAINER.md) - Using the packaged bundle in images and CI

### Reference

- [Troubleshooting](./docs/reference/TROUBLESHOOTING.md) - Common issues and solutions
- [Breaking Changes](./docs/reference/BREAKING-CHANGES.md) - Version migration notes

## Features

- 🌐 **Web-based SSH** - No client software required
- 🔐 **Multiple Auth Methods** - Password, private key, keyboard-interactive
- 📱 **Responsive Design** - Works on desktop and mobile
- 🎨 **Customizable** - Themes, fonts, and terminal settings
- 🔌 **WebSocket** - Real-time bidirectional communication
- 🐳 **Docker Ready** - Official Docker images available
- 🔧 **Exec Channel** - Run commands without opening a shell
- 🌍 **Environment Variables** - Pass custom environment to SSH sessions
- 🛡️ **Subnet Restrictions** - IPv4/IPv6 CIDR subnet validation for access control
- 📁 **SFTP Support** - File transfer capabilities (v2.6.0+)
- 📡 **Telnet Support** - Optional telnet protocol for legacy devices (disabled by default)

## Host Key Verification

Host key verification protects SSH connections against man-in-the-middle (MITM) attacks by validating the public key presented by the remote SSH server. When enabled, WebSSH2 compares the server's host key against a known-good key before allowing the connection to proceed. This is the same trust-on-first-use (TOFU) model used by OpenSSH.

The feature is **disabled by default** and must be explicitly enabled in configuration.

### Configuration

Add the `hostKeyVerification` block under `ssh` in `config.json`:

```json
{
  "ssh": {
    "hostKeyVerification": {
      "enabled": true,
      "mode": "hybrid",
      "unknownKeyAction": "prompt",
      "serverStore": {
        "enabled": true,
        "dbPath": "/data/hostkeys.db"
      },
      "clientStore": {
        "enabled": true
      }
    }
  }
}
```

### Modes of Operation

The `mode` setting is a shorthand that controls which key stores are active. Explicit `serverStore.enabled` and `clientStore.enabled` flags override the mode defaults when set.

| Mode | Server Store | Client Store | Description |
|------|:---:|:---:|---|
| `server` | on | off | Keys are verified exclusively against the server-side SQLite database. The client is never prompted. Best for locked-down environments where an administrator pre-seeds all host keys. |
| `client` | off | on | The server delegates verification to the browser client. The client stores accepted keys locally (e.g. in IndexedDB). Useful when no server-side database is available. |
| `hybrid` | on | on | The server store is checked first. If the key is unknown there, the client is asked. Provides server-enforced trust with client-side fallback for new hosts. **(default)** |

### Unknown Key Actions

When the server store doesn't have a host key and the client store is disabled (`server` mode, or `clientStore.enabled: false`), the `unknownKeyAction` setting determines what happens. With the client store enabled (`hybrid` and `client` modes), the server always hands an unknown key to the browser, which prompts the user to accept or reject it; `unknownKeyAction` has no effect there.

| Action | Behavior |
|--------|----------|
| `prompt` | Emit a `hostkey:verify` event to the client and wait for the user to accept or reject the key. Connection is blocked until the user responds or the 30-second timeout expires. **(default)** |
| `alert` | Emit a `hostkey:alert` event to the client as a notification, but allow the connection to proceed. The key is not stored; the alert will appear again on the next connection. |
| `reject` | Emit a `hostkey:rejected` event and refuse the connection immediately. Only pre-seeded keys in the server store will be accepted. |

### Environment Variables

All host key settings can be configured via environment variables. Environment variables override `config.json` values.

| Variable | Config Path | Type | Default | Description |
|----------|-------------|------|---------|-------------|
| `WEBSSH2_SSH_HOSTKEY_ENABLED` | `ssh.hostKeyVerification.enabled` | boolean | `false` | Enable or disable host key verification |
| `WEBSSH2_SSH_HOSTKEY_MODE` | `ssh.hostKeyVerification.mode` | string | `hybrid` | Verification mode: `server`, `client`, or `hybrid` |
| `WEBSSH2_SSH_HOSTKEY_UNKNOWN_ACTION` | `ssh.hostKeyVerification.unknownKeyAction` | string | `prompt` | Action for unknown keys: `prompt`, `alert`, or `reject`. Applies only when the client store is disabled; see [Unknown Key Actions](#unknown-key-actions) |
| `WEBSSH2_SSH_HOSTKEY_DB_PATH` | `ssh.hostKeyVerification.serverStore.dbPath` | string | `/data/hostkeys.db` | Path to the SQLite host key database |
| `WEBSSH2_SSH_HOSTKEY_SERVER_ENABLED` | `ssh.hostKeyVerification.serverStore.enabled` | boolean | `true` | Enable the server-side SQLite store |
| `WEBSSH2_SSH_HOSTKEY_CLIENT_ENABLED` | `ssh.hostKeyVerification.clientStore.enabled` | boolean | `true` | Enable the client-side (browser) store |

### SQLite Server Store Setup

The server store uses a SQLite database that is opened in **read-only** mode at runtime. You must create and populate the database ahead of time using the seeding script (see below).

**Creating the database:**

```bash
# Probe a host to create and populate the database
npm run hostkeys -- --host ssh.example.com
```

The script automatically creates the database file (and parent directories) at the configured `dbPath` if it does not exist.

**Bulk seeding from a hosts file (capped at 1000 entries by default):**

```bash
# Probe each line of hosts.txt; refuses files with more than 1000 entries.
npm run hostkeys -- --hosts hosts.txt
# Override the cap for a legitimate large rollout:
npm run hostkeys -- --hosts hosts.txt --max-hosts 5000
```

**Importing from an OpenSSH `known_hosts` file:**

The `--known-hosts` command is a **dry-run by default** — it prints a
preview of the parsed entries and exits without touching the database.
This is a deliberate safety gate because every entry in the trust store
is trusted unconditionally by the server at startup. Inspect the preview,
verify the source is what you expected, then re-run with `--commit`:

```bash
# Preview only (no writes)
npm run hostkeys -- --known-hosts ~/.ssh/known_hosts

# After verifying the preview, commit:
npm run hostkeys -- --known-hosts ~/.ssh/known_hosts --commit
```

**Docker volume mounting:**

When running in Docker, mount a volume to the directory containing your database so it persists across container restarts. The mount path must match the `dbPath` value in your configuration:

```bash
docker run --rm -p 2222:2222 \
  -v /path/to/local/hostkeys:/data \
  -e WEBSSH2_SSH_HOSTKEY_ENABLED=true \
  -e WEBSSH2_SSH_HOSTKEY_DB_PATH=/data/hostkeys.db \
  ghcr.io/billchurch/webssh2:latest
```

**Where can the database file live?**

For safety, the seeding CLI refuses to create new parent directories
outside an allowlist:

- `/data` (the documented default)
- The directory of `WEBSSH2_SSH_HOSTKEY_DB_PATH` if set
- The directory of `ssh.hostKeyVerification.serverStore.dbPath` in `config.json` if set
- The current working directory

Pointing `--db` at a path whose parent directory **already exists** is
always allowed. The restriction only applies when the seeder would have
to create new directories outside the allowlist.

### Seeding from inside the production container

> **WARNING:** You **must** mount `/data` (named volume or bind mount) before
> running any seeding commands inside a production container. The image
> deliberately does **not** declare `VOLUME /data` — without an operator-
> provided mount, the seeded `hostkeys.db` is written to the container's
> writable layer and is destroyed by `docker rm`. The absent `VOLUME`
> directive is intentional: silent anonymous-volume data loss (which is what
> Docker does when a `VOLUME` is declared but unmounted) is a worse failure
> mode than container-fs loss, because the latter is an obvious operator
> mistake while the former looks like everything is working until the
> container is removed.

The production image ships the compiled CLI at `dist/scripts/host-key-seed.js`
and exposes it via `npm run hostkeys:prod`. The dev-only `npm run hostkeys`
script uses `tsx` (a devDependency that is **not** present in the image), so
inside the container you must always use `:prod`.

The image has no package manager: its `npm` is a small shim that runs only
`npm run hostkeys:prod`, and every other npm command fails with a message.
`node dist/scripts/host-key-seed.js` (run from `/srv/webssh2`, the working
directory) is the same CLI and takes the same options, without the `--`:

```bash
docker exec <container> node dist/scripts/host-key-seed.js --host ssh.example.com
```

**Seed against a running container** (most common):

```bash
docker exec <container> npm run hostkeys:prod -- --host ssh.example.com
```

**One-shot pre-seed before the first container start:**

```bash
docker run --rm \
  -v hostkeys-data:/data \
  -e WEBSSH2_SSH_HOSTKEY_DB_PATH=/data/hostkeys.db \
  ghcr.io/billchurch/webssh2:latest \
  npm run hostkeys:prod -- --host ssh.example.com
```

**Troubleshooting:**

- **`EACCES: permission denied` writing `/data/hostkeys.db`** — the
  bind-mounted host directory is not writable by uid 1000 (the `node` user
  inside the container). Either `chown 1000:1000 /path/on/host/hostkeys` on
  the host before mounting, or switch to a named volume managed by the
  Docker daemon (named volumes inherit image ownership and avoid this).
- **The seeded database "disappears" between container restarts** — the
  operator forgot to mount `/data`. Verify with `docker inspect <container>`
  that `/data` is listed under `Mounts` as a `bind` or `volume` source, not
  a container-local path. The `examples/docker-compose.yml` file shows the
  expected named-volume setup.

### Seeding Script Usage

The `npm run hostkeys` command manages the SQLite host key database. It probes remote hosts via SSH to capture their public keys and stores them for later verification.

```bash
npm run hostkeys -- --help
```

**Probe a single host** (default port 22):

```bash
npm run hostkeys -- --host ssh.example.com
```

**Probe a host on a non-standard port:**

```bash
npm run hostkeys -- --host ssh.example.com --port 2222
```

**Bulk import from a hosts file** (one `host[:port]` per line, `#` comments
allowed; capped at 1000 entries by default — see `--max-hosts`):

```bash
npm run hostkeys -- --hosts servers.txt
```

**Import from an OpenSSH `known_hosts` file** (dry-run by default — add
`--commit` to actually write):

```bash
# Preview only (no writes)
npm run hostkeys -- --known-hosts ~/.ssh/known_hosts

# After verifying the preview, commit:
npm run hostkeys -- --known-hosts ~/.ssh/known_hosts --commit
```

**List all stored keys:**

```bash
npm run hostkeys -- --list
```

**Remove all keys for a host:port pair:**

```bash
npm run hostkeys -- --remove ssh.example.com:22
```

**Use a custom database path:**

```bash
npm run hostkeys -- --list --db /custom/path/hostkeys.db
```

If `--db` is not specified, the script reads `dbPath` from `config.json`, falling back to `/data/hostkeys.db`.

### Socket Protocol Reference

The following Socket.IO events are used for host key verification. This reference is intended for CLI clients and third-party implementors integrating with the WebSSH2 WebSocket protocol.

**Server to Client:**

| Event | Payload | Description |
|-------|---------|-------------|
| `hostkey:verify` | `{ host, port, algorithm, fingerprint, key }` | Server is requesting the client to verify an unknown host key. The client must respond with `hostkey:verify-response`. `key` is the base64-encoded public key; `fingerprint` is the `SHA256:...` hash. |
| `hostkey:verified` | `{ host, port, algorithm, fingerprint, source }` | The host key was successfully verified. `source` is `"server"` or `"client"` indicating which store matched. Informational only; no response required. |
| `hostkey:mismatch` | `{ host, port, algorithm, presentedFingerprint, storedFingerprint, source }` | The presented key does not match the stored key. The connection is refused. `source` indicates which store detected the mismatch. |
| `hostkey:alert` | `{ host, port, algorithm, fingerprint }` | An unknown key was encountered, the client store is disabled, and `unknownKeyAction` is set to `alert`. The connection proceeds. Informational only. |
| `hostkey:rejected` | `{ host, port, algorithm, fingerprint }` | An unknown key was encountered, the client store is disabled, and `unknownKeyAction` is set to `reject`. The connection is refused. |

**Client to Server:**

| Event | Payload | Description |
|-------|---------|-------------|
| `hostkey:verify-response` | `{ action }` | Client response to a `hostkey:verify` prompt. `action` must be `"accept"`, `"reject"`, or `"trusted"` (key was already known to the client). If no response is received within 30 seconds, the connection is refused. |

### Troubleshooting

**Feature appears to have no effect:**
Host key verification is disabled by default (`enabled: false`). Set `WEBSSH2_SSH_HOSTKEY_ENABLED=true` or `"enabled": true` in `config.json` to activate it.

**Database not found at runtime:**
The server store opens the database in read-only mode. If the file at `dbPath` does not exist, all lookups return `"unknown"` and the store operates in degraded mode. Run `npm run hostkeys` (`npm run hostkeys:prod` in the Docker image) to create and seed the database before starting the server.

**Host key mismatch:**
A `hostkey:mismatch` event means the SSH server is presenting a different key than what is stored in the database. This can happen after a legitimate server reinstall or key rotation. To resolve:

1. Verify the new key is legitimate (contact the server administrator).
2. Remove the old key: `npm run hostkeys -- --remove host:port`
3. Re-probe the host: `npm run hostkeys -- --host <hostname> --port <port>`

If you receive frequent mismatches for hosts you did not change, investigate for potential MITM attacks.

**Client verification times out:**
When using `prompt` mode, the client has 30 seconds to respond to a `hostkey:verify` event. If the client does not respond in time, the connection is refused. Ensure the client application handles the `hostkey:verify` Socket.IO event.

## Telnet Support

WebSSH2 includes optional telnet protocol support for connecting to legacy devices such as network switches, routers, and older systems that don't support SSH. Telnet is **disabled by default** and must be explicitly enabled.

> **Security Warning:** Telnet transmits all data in plain text, including credentials. Only use on trusted, isolated networks.

### Enabling Telnet

```bash
# Via environment variable
docker run --rm -p 2222:2222 \
  -e WEBSSH2_TELNET_ENABLED=true \
  ghcr.io/billchurch/webssh2:latest
```

Or in `config.json`:

```json
{
  "telnet": {
    "enabled": true
  }
}
```

Once enabled, access telnet at `http://localhost:2222/telnet` or connect to a specific host at `http://localhost:2222/telnet/host/192.168.1.1`.

### Telnet Features

- **Expect-style authentication** - Configurable regex patterns for login/password prompt detection
- **IAC negotiation** - Full RFC 854/857/858/1073/1091 support (ECHO, SGA, NAWS, TERMINAL_TYPE)
- **Subnet restrictions** - Limit which hosts can be reached via telnet
- **Security warnings** - Visual banner in the client UI reminding users of telnet's insecurity

For full configuration options, see [Environment Variables](./docs/configuration/ENVIRONMENT-VARIABLES.md) and [Config JSON](./docs/configuration/CONFIG-JSON.md).

## Release Workflow Overview

- **Development**: Run `npm install` (or `npm ci`) and continue using scripts such as `npm run dev` and `npm run build`. The TypeScript sources remain the source of truth. Run `npm run check:all` (lint, typecheck, unit and E2E tests) before each commit and before a release.
- **Release pipeline**: Use `npm ci --omit=dev`, `npm run build`, then `node dist/scripts/create-release-artifact.js` to produce `webssh2-<version>.tar.gz`, `manifest.json`, and a `.sha256` checksum. GNU tar is required to guarantee deterministic archives.
- **Packaged consumers (containers, downstream services)**: Download and verify the tarball, extract it, run `npm ci --omit=dev` from the extracted root (alongside `package.json`), and start with `NODE_ENV=production npm start`. The `prestart` script detects the precompiled bundle and skips rebuilding.

## Support

If you like what I do and want to support me, you can [buy me a coffee](https://www.buymeacoffee.com/billchurch)!

[![Buy Me A Coffee](https://www.buymeacoffee.com/assets/img/custom_images/orange_img.png)](https://www.buymeacoffee.com/billchurch)

## License

[MIT License](LICENSE)
