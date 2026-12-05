# WebSSH2 SSO Implementation

## Overview

WebSSH2 now supports secure Single Sign-On (SSO) authentication via HTTP POST requests, enabling integration with enterprise SSO solutions like F5 BIG-IP APM. This feature allows external authentication systems to automatically log users into SSH sessions without requiring manual credential entry.

**Security Enhancement**: As of the latest update, WebSSH2 uses **session-only authentication**, meaning all authentication data remains server-side in encrypted sessions.

## Features

- **POST Authentication**: Accept credentials via form-encoded POST requests
- **APM Header Awareness**: Requests carrying the fixed `x-apm-*` headers are treated as coming from an SSO proxy (see [SSO request headers](#sso-request-headers))
- **Session-Only Security**: Credentials never sent to client, stored only in server sessions
- **Zero Credential Exposure**: No passwords, usernames, or keys in HTML/JavaScript
- **Backward Compatibility**: Existing GET routes with Basic Auth remain unchanged
- **Session Management**: Credentials stored securely in HTTPOnly Express sessions
- **CSRF Protection**: Optional origin check (`Origin` / `Sec-Fetch-Site`) on the credential POST routes
- **Customizable Headers**: Support for custom terminal headers and styling

## Configuration

WebSSH2 supports SSO configuration through both environment variables (preferred) and `config.json` file. Environment variables take precedence over config.json settings.

### Environment Variables (Preferred)

Configure SSO using the following environment variables:

```bash
# Enable SSO functionality
export WEBSSH2_SSO_ENABLED=true

# Enable CSRF protection (recommended for production)
export WEBSSH2_SSO_CSRF_PROTECTION=true

# Trusted proxy IPs (comma-separated list)
export WEBSSH2_SSO_TRUSTED_PROXIES="10.0.0.1,192.168.1.100"
```

### Configuration File (config.json)

Alternatively, add the following configuration to your `config.json`:

```json
{
  "sso": {
    "enabled": true,
    "csrfProtection": false,
    "trustedProxies": ["10.0.0.1", "192.168.1.100"]
  }
}
```

### Configuration Options

| Option | Environment Variable | Type | Description | Default |
|--------|---------------------|------|-------------|---------|
| `enabled` | `WEBSSH2_SSO_ENABLED` | boolean | Enable/disable SSO functionality | `false` |
| `csrfProtection` | `WEBSSH2_SSO_CSRF_PROTECTION` | boolean | Check `Origin` / `Sec-Fetch-Site` on credential POSTs. Same-origin POSTs and origins in `http.allowedPostOrigins` pass | `false` |
| `trustedProxies` | `WEBSSH2_SSO_TRUSTED_PROXIES` | array/string | IP addresses of proxies that make their own credential POSTs; every request from them skips the CSRF origin check, so never list a proxy that relays browser requests (see below) | `[]` |

**Note:** Environment variables override config.json settings when both are present.

### SSO request headers

The SSO header names are fixed; they can't be renamed. The server checks
only whether a header is present, never its value:

| Header | Effect |
| --- | --- |
| `x-apm-username` | Exempts the POST from the CSRF origin check. With `x-apm-password`, also stops the server filling in `user.name` / `user.password` |
| `x-apm-password` | With `x-apm-username`, stops the server filling in `user.name` / `user.password` |
| `x-apm-session` | Exempts the POST from the CSRF origin check |

The header values are never used as SSH credentials: send the username
and password as `username` and `password` POST form fields (see
[BIG-IP APM Integration](#big-ip-apm-integration)). Make sure your proxy
strips these headers from client requests, since any request that carries
`x-apm-username` or `x-apm-session` skips the CSRF origin check.

> `sso.headerMapping.*` and the `WEBSSH2_SSO_HEADER_USERNAME`,
> `WEBSSH2_SSO_HEADER_PASSWORD` and `WEBSSH2_SSO_HEADER_SESSION`
> environment variables are still accepted for compatibility, but have no
> effect.

### CSRF protection for credential POSTs

With `csrfProtection` on, `POST /ssh`, `POST /ssh/host/:host` and the
telnet equivalents accept a request only when:

- it comes from a trusted proxy IP, or carries the `x-apm-username` or
  `x-apm-session` header, or
- the browser marks it `Sec-Fetch-Site: same-origin`, or
- its `Origin` is listed in `http.allowedPostOrigins`
  (`WEBSSH2_HTTP_ALLOWED_POST_ORIGINS`), or
- it has neither an `Origin` nor a `Sec-Fetch-Site` header (curl,
  scripts, server-to-server)

> **What `trustedProxies` exempts.** The exemption is decided by the TCP
> peer's address alone, before any browser header is read. A proxy that
> makes its own server-to-server POST after authenticating the user is what
> it is for. A reverse proxy or access gateway that *relays* browser
> requests (nginx, BIG-IP APM in front of the gateway) is the TCP peer of
> every request it forwards, so listing it turns the origin check off for
> all relayed traffic: a page on any site can then submit a credential form
> to the gateway through it, and the victim's browser lands in a terminal
> on a host the page chose. List only proxies that originate their own
> POSTs, or that themselves refuse cross-site credential POSTs; for a
> relaying proxy, leave `trustedProxies` empty and add the portal's origin
> to `http.allowedPostOrigins` instead.

If your SSO portal posts a login form from its own site, add the
portal's origin to `http.allowedPostOrigins`:

```bash
export WEBSSH2_HTTP_ALLOWED_POST_ORIGINS="https://portal.example.com"
```

Other requests get `403 {"error":"Forbidden"}`. The full decision table
is in [SECURITY.md](../../SECURITY.md#credential-post-csrf-protection).

## API Endpoints

### POST /ssh/host/

Authenticate and connect to the default configured host.

**Request:**

```http
POST /ssh/host/
Content-Type: application/x-www-form-urlencoded

username=john&password=secret123&port=22
```

### POST /ssh/host/:host

Authenticate and connect to a specific host.

**Request:**

```http
POST /ssh/host/myserver.example.com
Content-Type: application/x-www-form-urlencoded

username=john&password=secret123&port=2222
```

### Supported Parameters

| Parameter | Type | Description | Required |
|-----------|------|-------------|----------|
| `username` | string | SSH username | Yes |
| `password` | string | SSH password | Yes |
| `host` | string | Target SSH server | No (uses URL param or default) |
| `port` | number | SSH port | No (default: 22) |
| `sshterm` | string | Terminal type | No (default: xterm-256color) |
| `header.name` | string | Custom header text | No |
| `header.background` | string | Header background color | No |
| `allowreplay` | boolean | Ignored: replay is set by [`options.allowReplay`](../configuration/CONFIG-JSON.md#credential-replay-optionsallowreplay) | No |
| `mrhsession` | string | Ignored and not stored | No |
| `readyTimeout` | number | Ignored: the timeout is `ssh.readyTimeout` | No |
| `replaydatestart`, `replaydateend`, `replayexitcode`, `replayexitsignal`, `sessionid`, `sessionusername`, `userhash` | string | Ignored and not stored (old session-recording fields that nothing read) | No |

> Note: the legacy `header.color` POST field was removed in
> [issue #102](https://github.com/billchurch/webssh2_client/issues/102).
> Use `header.background` (validated CSS color) for colored header bars.

## BIG-IP APM Integration

### 1. Configure WebSSO

In BIG-IP APM, create a WebSSO configuration:

1. Navigate to Access > Single Sign-On > Forms-Based
2. Create a new configuration with:
   - Form action: `/ssh/host/*`
   - Username field: `username`
   - Password field: `password`
   - Method: POST

> [!IMPORTANT]
> Credential replay is off by default in releases after 6.3.0. If users answer
> `sudo` or step-up prompts with the **Credentials** menu item, set
> `WEBSSH2_OPTIONS_ALLOW_REPLAY=true`. See
> [Credential Replay](../configuration/CONFIG-JSON.md#credential-replay-optionsallowreplay).

### 2. Map Session Variables

Configure APM to map session variables to form fields:

```text
session.logon.last.username → username
session.logon.last.password → password
```

WebSSH2 reads credentials only from these form fields. It doesn't read
them from `X-APM-Username` / `X-APM-Password` headers, so an iRule that
injects those headers doesn't log the user in (see
[SSO request headers](#sso-request-headers)).

## Example HTML Form

```html
<!DOCTYPE html>
<html>
<head>
    <title>SSH Login</title>
</head>
<body>
    <form action="/ssh/host/myserver.example.com" method="POST">
        <input type="text" name="username" placeholder="Username" required>
        <input type="password" name="password" placeholder="Password" required>
        <input type="hidden" name="port" value="22">
        <input type="hidden" name="header.name" value="Production Server">
        <input type="hidden" name="header.background" value="red">
        <button type="submit">Connect</button>
    </form>
</body>
</html>
```

## JavaScript Example

```javascript
async function connectSSH(host, credentials) {
    const formData = new URLSearchParams({
        username: credentials.username,
        password: credentials.password,
        port: credentials.port || 22,
        'header.name': `SSH: ${host}`,
        'header.background': 'green'
    });
    
    const response = await fetch(`/ssh/host/${host}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData,
        credentials: 'include'
    });
    
    if (response.ok) {
        window.location.href = response.url;
    } else {
        console.error('Authentication failed');
    }
}
```

## Testing

### Manual Testing

Use the provided test script:

```bash
./examples/test-sso.sh
```

Or test with curl:

```bash
# Test POST authentication
curl -X POST http://localhost:2222/ssh/host/localhost \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "username=myuser&password=mypass&port=22"
```

### Automated Testing

Run the test suite:

```bash
npm test -- tests/post-auth.test.js
```

## Security Architecture

### Session-Only Authentication Flow

1. **Client sends credentials** via POST or Basic Auth
2. **Server validates** and stores in Express session
3. **Server returns HTML** with only connection info (host/port)
4. **Client connects** via WebSocket with session cookie
5. **Server authenticates** using session credentials
6. **SSH connection established** without client-side credentials

### What's Sent to Client

```html
<!-- Client receives only (no username, password, or private keys): -->
<script type="application/json" id="webssh2-config">
{
  "socket": { "url": "...", "path": "/ssh/socket.io" },
  "ssh": { "host": "server.com", "port": 22 },
  "autoConnect": true
}
</script>
```

## Security Considerations

1. **Always use HTTPS** in production to encrypt credentials in transit
2. **Session-only authentication** ensures credentials never reach the browser
3. **HTTPOnly cookies** prevent JavaScript access to session tokens
4. **Enable CSRF protection** (or set `http.allowedPostOrigins`) when not using trusted proxies
5. **Configure trusted proxies** carefully to prevent unauthorized access
6. **Validate all input** on the server side
7. **Implement rate limiting** to prevent brute force attacks
8. **Log authentication attempts** for security auditing
9. **Use secure session storage** with proper timeout configurations
10. **No credential caching** in browser, proxy, or CDN logs

## Migration Guide

### From Basic Auth to SSO

Existing deployments using Basic Auth will continue to work without changes. To migrate:

1. Enable SSO in configuration
2. Update client applications to use POST instead of GET
3. Remove credentials from URLs
4. Update any custom authentication logic

### Backward Compatibility

All existing routes remain functional:

- `GET /ssh/host/:host` with Basic Auth headers
- WebSocket authentication for interactive login
- URL parameters other than credentials (`host`, `port`, `username`, ...).
  A `password`, `privateKey` or `passphrase` in the query string is refused
  with `400` (see [URL Parameters](../configuration/URL-PARAMETERS.md#credentials-are-not-accepted-in-the-url))

## Troubleshooting

### Common Issues

1. **401 Unauthorized**: Check username/password correctness
2. **403 Forbidden** with `{"error":"Forbidden"}`: the CSRF origin check rejected the POST. Look for the `policy_block` log event; its `step` shows which rule failed. Add the posting site to `http.allowedPostOrigins`
3. **Connection Timeout**: Verify host is reachable
4. **Session Issues**: Clear cookies and retry

### Debug Mode

Enable debug logging:

```bash
DEBUG=webssh2:* npm start
```

### Check SSO Configuration

```javascript
// In browser console
fetch('/ssh/config').then(r => r.json()).then(console.log)
```

## Support

For issues or questions:

- GitHub Issues: [webssh2/issues](https://github.com/billchurch/webssh2/issues)
- Documentation: [webssh2/docs](https://github.com/billchurch/webssh2/tree/main/docs)
