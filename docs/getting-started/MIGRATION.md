# WebSSH2 v2.0 Migration Guide

## Upgrading to 6.4.2

6.4.2 stops other sites from changing a user's WebSSH2 session through
links and page loads. Pages of the gateway itself, typed URLs and bookmarks,
and clients without browser headers (curl, scripts) work as before. Check
these if a portal or identity provider on another origin links to WebSSH2:

- **Cross-origin logout links are refused.** A link or post-logout redirect
  from another origin, including a sibling subdomain, to `/ssh/reauth` or
  `/ssh/force-reconnect` now gets `403 Forbidden` and doesn't log the user
  out, as `/ssh/clear-credentials` has done since 6.4.0. Point such links
  at a page of the gateway instead.
- **A cross-site `/ssh/host/` link after a failed login shows the login
  form** instead of answering `401`. The failed login stays recorded, so the
  link doesn't auto-connect with the cached Basic Auth credentials. To make
  the browser ask for new Basic Auth credentials, open the gateway URL
  directly.
- **A cross-site link no longer replaces a login the user already has.**
  With server-configured `user.*` credentials, a link from another site
  serves the login form instead of swapping the user's own login for the
  configured one. A login made by POST or SSO is no longer replaced by
  cached Basic Auth credentials. A deep link to an allowed target
  (`ssh.basicAuthAllowedHosts` or `ssh.host`) still connects as before.

Over plain HTTP, browsers don't send the headers this relies on, so these
checks only apply over HTTPS. See [Routes](../api/ROUTES.md).

## Upgrading to 6.4.1

- **Host keys are decided per host.** When a host already has a key stored
  (server store or browser store), a key of any other type is now refused
  as a mismatch instead of being offered as a new, unknown key. For hosts
  in the server store, their stored key types are offered first, so a host
  that adds an ed25519 key next to a stored RSA key keeps connecting on RSA.
  To trust a new key type, add it to the store (the seed CLI, or Settings in
  the browser).
- **`unknownKeyAction: 'reject'` now applies with the browser store**
  (`hybrid` and `client` modes): a key the browser has not stored is refused
  without a prompt. Keys the browser already trusts still connect.
- If you change the host-key algorithm list or preset, a host pinned only in
  the browser can now show a mismatch; remove the old key in Settings and
  accept the new one.

See [Host Key Verification](../configuration/CONFIG-JSON.md#host-key-verification).

## Upgrading to 6.4.0

6.4.0 is a security release. Most deployments need no change, but read the
first three items before you upgrade.

> [!IMPORTANT]
> **Credential replay is off by default.** `options.allowReplay`
> (`WEBSSH2_OPTIONS_ALLOW_REPLAY`) now defaults to `false`; it was `true`.
> If your users rely on the **Credentials** menu item (replaying their own
> password, for example after a BIG-IP APM WebSSO login with an ephemeral
> password, for `sudo` or step-up prompts), set
> `WEBSSH2_OPTIONS_ALLOW_REPLAY=true` or `"options": { "allowReplay": true }`.
> Replay only ever sends the password the visitor typed for the current
> connection, never the server-configured `user.password`. See
> [Credential Replay](../configuration/CONFIG-JSON.md#credential-replay-optionsallowreplay).

> [!IMPORTANT]
> **Passwords in the URL are refused.** A request to `/ssh`, `/ssh/host/…`,
> `/telnet` or `/telnet/host/…` with `password`, `privateKey` or
> `passphrase` in the query string now gets HTTP 400. Send credentials in a
> POST body, with HTTP Basic Auth, or let the user type them. On auto-login
> `/ssh/host/…` pages, `env` and header values in the query apply only to
> same-origin or typed navigation, so setting `env` by URL there needs HTTPS
> or `localhost`. See [URL parameters](../configuration/URL-PARAMETERS.md).

> [!IMPORTANT]
> **Concurrent logged-in sessions are limited by default**, derived from the
> container's memory limit (or the machine's memory when there is none):
>
> | Memory limit | `ssh.maxSessions` | `ssh.maxSessionsPerClient` |
> | --- | --- | --- |
> | 512 MiB | 76 | 10 |
> | 1 GiB | 153 | 20 |
> | 2 GiB | 307 | 39 |
> | 4 GiB | 614 | 77 |
>
> At a limit, a new login gets "Server busy: session limit reached"; no
> running session is closed. If you run more sessions at once, give the
> container more memory or set `WEBSSH2_SSH_MAX_SESSIONS` and
> `WEBSSH2_SSH_MAX_SESSIONS_PER_CLIENT`.

### Behind a reverse proxy: set `http.trustProxy`

Per-address limits, rate limits and the client address in logs and syslog
now use the forwarded address only when the proxy is trusted through
[`http.trustProxy`](../configuration/CONFIG-JSON.md#running-behind-a-reverse-proxy-httptrustproxy).
Without it, every visitor shares the proxy's address. While it is unset,
the per-address connection and session limits are skipped for loopback and
private peers, and a `security_posture` warning says so once.

### Other changes you may notice

- **Socket.IO handshakes** need the page token the gateway puts in the
  client page, or an origin listed in
  [`http.origins`](../configuration/CONFIG-JSON.md#socketio-origins-httporigins).
  If you embed the client from another origin, list that origin. Open tabs
  from before the upgrade must be reloaded once.
- **Telnet** never logs in automatically with SSH session credentials.
- **The session is renewed at login**, and a cross-site request to
  `/ssh/clear-credentials` is refused (403).
- **Resource limits** ship on by default (ADR 0002 exception (f)): output
  flow control, input and exec budgets, a memory backstop that refuses new
  sockets and sheds the largest holders under pressure, at most 32 open
  connections per client address and 2,000 in total, a 128 KiB message
  limit before login (1 MB after), bounded SFTP listings
  (`truncated` / `omitted` in replies), and a bounded session store
  (sessions that never complete a login expire after 10 minutes). Every
  limit is a setting; see
  [SSH stream backpressure and output limits](../configuration/CONFIG-JSON.md#ssh-stream-backpressure-and-output-limits).
- `npm start` and the Docker image run `node --expose-gc`.
- **Exec output** reaches the client as binary data, not a string.
- **Name lookups** use c-ares first, with per-client limits and a 10 s
  deadline; `/etc/hosts` is read first, and short names and `localhost` use
  the system resolver. See
  [Name Resolution Limits](../configuration/CONFIG-JSON.md#name-resolution-limits-dns).
- **Boolean environment variables** accept `true/false`, `1/0`, `yes/no`
  and `on/off` in any case; any other value is ignored with a warning
  instead of silently meaning `false`.
- **`allowedSubnets`**: `0.0.0.0/0` and `::/0` now match everything (with a
  warning), and a malformed entry is dropped with a warning; a list with no
  valid entry refuses every target.
- **Logs**: telnet sessions are logged as `protocol: "telnet"`; records are
  escaped so a value cannot split or forge a line; new `socket_limit` and
  `memory_pressure` events.

This guide helps you migrate from WebSSH2 v0.2.x to v2.0, which includes the modernization to Node.js 22 and significant architectural improvements.

## Overview

WebSSH2 v2.0 represents a major modernization effort that includes:

- **Node.js 22 LTS** requirement (upgraded from v6.9.1+)
- **ES Modules** throughout the codebase (modern JavaScript imports/exports)
- **Async/Await** patterns replacing callback-based code
- **Updated Dependencies** including Socket.IO 4.8.1, Express 5.1.0, SSH2 1.17
- **Enhanced Security** with modern HTTP security headers and CSP
- **Comprehensive Testing** with Node.js native test runner and Playwright
- **Improved Configuration** with environment variable support

## Prerequisites

Before upgrading to v2.0:

1. **Upgrade Node.js** to version 22 LTS or higher
2. **Review your configuration** against the breaking changes
3. **Test your setup** in a non-production environment first

## Step-by-Step Migration

### 1. Node.js Version

**Required Action:** Upgrade to Node.js 22 LTS

```bash
# Check current version
node --version

# Install Node.js 22 LTS (use your preferred method)
# Via nvm:
nvm install 22
nvm use 22

# Via package manager or download from nodejs.org
```

### 2. Configuration Updates

**Required Action:** Update your `config.json` file structure

The configuration format has changed significantly. See [CONFIG.md](../configuration/CONFIG-JSON.md) for detailed breaking changes.

**Key Changes:**
- `socketio` section removed → replaced by internal configuration
- `algorithms` moved to `ssh.algorithms`
- New `http.origins` replaces `socketio.origins`
- Enhanced SSH authentication options

**Migration Steps:**

1. **Backup your current config:**
   ```bash
   cp config.json config.json.backup
   ```

2. **Create new config structure:**
   ```json
   {
     "listen": {
       "ip": "0.0.0.0",
       "port": 2222
     },
     "http": {
       "origins": ["*:*"]
     },
     "ssh": {
       "algorithms": {
         // Move your old algorithms here
       }
     }
   }
   ```

3. **Environment Variables (New!):**
   You can now use environment variables instead of config.json:
   ```bash
   export WEBSSH2_LISTEN_PORT=2222
   export WEBSSH2_HTTP_ORIGINS='["localhost:*"]'
   ```

### 3. Dependencies and Installation

**Required Action:** Fresh installation of dependencies

```bash
# Remove old dependencies
rm -rf node_modules package-lock.json

# Install with Node.js 22
npm install
```

### 4. Security Headers (Automatic)

**No Action Required:** v2.0 automatically includes modern security headers:

- Content Security Policy (CSP)
- X-Frame-Options: DENY
- X-Content-Type-Options: nosniff
- Strict-Transport-Security (HTTPS only)

### 5. Client Module Changes

**Required Action:** None for the bundled client.

At v2.0 the client moved into a separate npm package, `webssh2_client`. After
6.1.0 ([#624](https://github.com/billchurch/webssh2/pull/624)) it is built from the `client/` workspace in this repository instead, and
`npm run build` builds it with the server. If you have custom client
modifications, see [Development Setup](../development/SETUP.md).

### 6. Testing Your Migration

**Recommended Actions:**

1. **Start the server:**
   ```bash
   npm start
   # or for development:
   npm run dev
   ```

2. **Run tests:**
   ```bash
   npm test
   ```

3. **Check connectivity:**
   - Access `http://localhost:2222/ssh/host/your-ssh-server`
   - Test SSH authentication
   - Verify terminal functionality

## Feature Improvements in v2.0

### Enhanced Authentication
- SSH private key authentication
- Encrypted private key support with passphrase
- Keyboard-interactive authentication improvements
- POST-based authentication for enterprise SSO

### Modern Development Experience
- Hot-reload development mode
- Comprehensive test suite
- ESLint and Prettier integration
- TypeScript definitions

### Security Enhancements
- Automatic security headers
- Content Security Policy
- Input sanitization and validation
- Session management improvements

## Docker Users

**Required Action:** Update your Docker setup

### Docker Working Directory Change (v2.3.3+)

**BREAKING CHANGE:** The Docker container working directory has changed:
- **Old path:** `/usr/src/app` (used in v2.0 - v2.3.2)
- **New path:** `/srv/webssh2` (v2.3.3+)

**Impact:** If you mount `config.json` or other files into the container, you must update your mount paths.

**Before (v2.3.2 and earlier):**
```bash
docker run -d \
  -v "$(pwd)/config.json:/usr/src/app/config.json:ro" \
  billchurch/webssh2:2.3.2
```

**After (v2.3.3+):**
```bash
docker run -d \
  -v "$(pwd)/config.json:/srv/webssh2/config.json:ro" \
  billchurch/webssh2:latest
```

**Docker Compose Update:**
```yaml
# Before
volumes:
  - ./config.json:/usr/src/app/config.json:ro

# After
volumes:
  - ./config.json:/srv/webssh2/config.json:ro
```

### Custom Dockerfiles

```dockerfile
# Use Node.js 22 base image
FROM node:22-alpine

# Update WORKDIR to new path
WORKDIR /srv/webssh2

# Your existing Dockerfile should work with minimal changes
```

For docker-compose users, the image will automatically use Node.js 22 when you pull the latest version.

## Troubleshooting Common Issues

### Issue: "Cannot find module" errors
**Solution:** Ensure you're using Node.js 22 and have run `npm install`

### Issue: Configuration not loading
**Solution:** Check your `config.json` against the new structure in [CONFIG.md](../configuration/CONFIG-JSON.md)

### Issue: Client assets not loading
**Solution:** Run `npm run build`, which builds the client into `dist/public`

### Issue: WebSocket connection fails
**Solution:** Verify your `http.origins` configuration matches your client URLs

### Issue: SSH connection fails
**Solution:** Check your `ssh.algorithms` configuration and SSH server compatibility

## Rollback Instructions

If you need to rollback to v0.2.x:

1. **Restore Node.js version:**
   ```bash
   nvm use 16  # or your previous version
   ```

2. **Restore configuration:**
   ```bash
   cp config.json.backup config.json
   ```

3. **Install previous version:**
   ```bash
   git checkout v0.2.24
   npm install --production
   ```

## Getting Help

- **Issues:** Report problems at https://github.com/billchurch/webssh2/issues
- **Discussions:** Use GitHub Discussions for questions
- **Documentation:** See docs/ directory for detailed guides

## Next Steps

After successful migration:

1. **Review security settings** in your production environment
2. **Update monitoring/logging** to work with new log formats
3. **Consider enabling new features** like environment variable configuration
4. **Update your deployment scripts** to use Node.js 22

## Summary

WebSSH2 v2.0 brings significant improvements in performance, security, and maintainability. While the migration requires some configuration updates, the modernized codebase provides a solid foundation for future development.

The investment in upgrading to v2.0 provides:
- Better performance with modern JavaScript
- Enhanced security posture
- Improved development experience
- Long-term maintainability with current Node.js LTS