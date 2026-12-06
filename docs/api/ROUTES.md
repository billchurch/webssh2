# API Routes

[← Back to API](../api/) | [← Back to Documentation](../)

## Overview

WebSSH2 provides several HTTP routes for different authentication methods and utility functions.

## Main Routes

### 1. `/ssh` - Interactive Login

- **URL:** `http(s)://your-webssh2-server/ssh`
- **Method:** GET
- **Features:**
  - Interactive login form
  - Terminal configuration options
  - Supports both password and private key authentication

**Screenshots:**

Login Form:
![Login Form](https://github.com/user-attachments/assets/829d1776-3bc5-4315-b0c6-9e96a648ce06)

Terminal Configuration:
![Terminal Configuration](https://github.com/user-attachments/assets/bf60f5ba-7221-4177-8d64-946907aed5ff)

### 2. `/ssh/host/:host` - HTTP Basic Auth ⚠️ **DEPRECATED**

> **⚠️ DEPRECATION NOTICE:** HTTP Basic Authentication is deprecated and may be removed in a future version. We strongly recommend using **HTTP POST Authentication** for SSO integration and modern authentication workflows.

- **URL:** `http(s)://your-webssh2-server/ssh/host/:host`
- **Method:** GET
- **Authentication:** HTTP Basic Auth (deprecated)
- **Status:** Still functional but deprecated
- **Features:**
  - Quick connections to specific hosts
  - Optional `port` parameter (e.g., `?port=2222`)
- **Migration:** Use POST authentication for new implementations

#### HTTP Basic Auth Behavior

Basic Auth credentials auto-connect only to a target that
`ssh.basicAuthAllowedHosts` allows (unset: `ssh.host`/`ssh.port`, or any host
when only `ssh.allowedSubnets` is set). For any other target the page opens
the login form with the host and port filled in, and the Basic Auth
credentials are not used. See
[Basic Auth Allowed Hosts](../configuration/CONFIG-JSON.md#basic-auth-allowed-hosts-sshbasicauthallowedhosts).

A browser resends cached Basic Auth on every navigation, a link on another
site included. When the browser marks the request as sent by another site
(`Sec-Fetch-Site: cross-site` or `same-site`), the route leaves the session
as it was:

- For a target that isn't allowed it serves the login form, and the login
  stored for an allowed target stays in place. The page never shows or
  connects with that stored login, and its socket takes none of the
  session's env vars.
- After a failed SSH login it serves the login form and keeps the failure
  recorded, instead of clearing it and answering `401`. The browser's cached
  Basic Auth credentials stay as they were: to replace them (a changed
  password), open the gateway URL directly, which answers `401` and prompts.
- With server-configured `user.name`/`user.password`, it serves the login
  form instead of replacing the user's own login with them, or of storing
  them for a target other than `ssh.host`/`ssh.port` (a same-origin request
  for such a target still gets `403`).
- It serves the login form instead of replacing a login made by POST
  (`POST /ssh`, SSO) with the browser's Basic Auth, whatever the target.
- The login form takes no header text from the link.
- A link to an allowed target still connects there with the browser's Basic
  Auth, as before. It may point a Basic Auth login at that target, and it
  still clears env vars kept from an earlier page, since they belonged to
  the login's earlier target.

A cross-site `GET /ssh` takes no header text from the link and keeps the
session's env vars, but the page still connects with the stored login, so
portal links to `/ssh` keep working. If that login fails, the failure is
recorded and the stored login ends, as it would for the user's own page.

A page of the gateway itself, a URL the user opened, and a client that sends
no `Sec-Fetch-Site` keep the behaviour above: the stored login is cleared for
a target that isn't allowed, and a recorded failure is cleared with a `401`.
On a plain-HTTP host name browsers send no `Sec-Fetch-Site`, so there a
cross-site link is treated like a typed URL; serve the gateway over HTTPS.

WebSSH2 validates SSH credentials immediately upon receiving HTTP Basic Auth credentials. This ensures only valid SSH credentials proceed to the terminal interface.

**Expected Behavior:**

1. **URL without embedded credentials:**

   ```text
   http://localhost:2222/ssh/host/example.com
   ```

   - Invalid credentials → 401 Unauthorized
   - Browser shows auth dialog
   - User can enter correct credentials
   - Success

2. **URL with embedded credentials:**

   ```text
   http://user:pass@localhost:2222/ssh/host/example.com
   ```

   - Browser always uses URL credentials
   - Never prompts for new ones
   - Invalid credentials → 401 Unauthorized
   - No re-authentication possible
   - User must manually remove bad credentials from URL to retry

**Important:** This is standard HTTP Basic Auth behavior. URLs with embedded credentials take absolute precedence over HTTP auth dialogs. For interactive re-authentication on failure, use URLs without embedded credentials.

### 3. `/ssh` - HTTP POST Auth ✅ **RECOMMENDED**

- **URL:** `http(s)://your-webssh2-server/ssh`
- **Method:** POST
- **Content-Type:** `application/json`
- **Status:** Recommended for SSO and modern authentication
- **Features:**
  - Clean separation from Basic Auth routes
  - Better integration with SSO systems (SAML, OAuth)
  - More secure credential handling
  - Protected against CSRF by the origin check (`http.allowedPostOrigins`; see SECURITY.md)
  - Supports complex authentication flows
  - Better suited for programmatic access
  - No session credential conflicts

#### Request Body

```json
{
  "username": "string",        // Required
  "password": "string",        // Required
  "host": "string",           // Required
  "port": 22,                 // Optional (default: 22)
  "sshterm": "xterm-256color" // Optional
}
```

#### Example: Basic POST Request

```bash
curl -X POST "http://localhost:2222/ssh" \
  -H "Content-Type: application/json" \
  -d '{
    "username": "myuser",
    "password": "mypass",
    "host": "example.com",
    "port": 22,
    "sshterm": "xterm-256color"
  }'
```

#### Example: SSO Integration

```javascript
// SAML/OAuth → WebSSH2 integration
const response = await fetch('/ssh', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${ssoToken}`
  },
  body: JSON.stringify({
    username: await getSSOUsername(ssoToken),
    password: await getSSOPassword(ssoToken),
    host: targetHost,
    port: 22
  })
});
```

## Utility Routes

### `/ssh/reauth` - Clear Session and Re-authenticate

- **URL:** `http(s)://your-webssh2-server/ssh/reauth`
- **Method:** GET
- **Purpose:** Clears all stored session credentials and redirects to fresh login
- **Use Case:** When credentials are stuck or you need to force re-authentication
- **Behavior:** Clears the session's auth state (the stored credentials, the auth method flags `usedBasicAuth` and `authMethod`, a recorded login failure `authFailed`, and the stored target `sshHost`/`sshPort`/`sshterm`) the session environment variables, and the markers that keep a logged-in session in the session store's established pool (`sshLoginVerified`, `sshLoginClient`), then redirects to `/ssh`. Env vars from one Basic Auth login don't carry over to the next user of the session, and the logged-out session counts as provisional again. Other session data is kept.
- **Response:** 302 Redirect to `/ssh`
- **Who may call it:** the same requests as `/ssh/clear-credentials`; another site's request gets `403 {"error":"Forbidden"}` and clears nothing. A logout link or post-logout redirect from a portal or identity provider on another origin, including a sibling subdomain, is refused too; link users to a page of the gateway instead.

### `/ssh/clear-credentials` - Clear Credentials Only

- **URL:** `http(s)://your-webssh2-server/ssh/clear-credentials`
- **Method:** GET
- **Purpose:** Clears stored SSH credentials from session
- **Behavior:** Removes what `/ssh/reauth` removes: the session's auth state, its environment variables and its logged-in markers. The session itself is kept. A WebSocket connection made afterwards does not authenticate with the removed credentials. The response also sends `Clear-Site-Data: "cookies"`, so the browser drops its cached HTTP Basic credentials and the next `/ssh/host/` visit asks for a new login.
- **Response:** 200 OK with header `Clear-Site-Data: "cookies"` and JSON body: `{ "message": "Credentials cleared." }`
- **Who may call it:** a page of the gateway itself (`Sec-Fetch-Site: same-origin`), a URL the user opened directly (address bar or bookmark, `Sec-Fetch-Site: none`), or a client that sends neither `Sec-Fetch-Site` nor `Origin` (curl, scripts). A request another site makes the browser send (an `<img>`, a link, a form; `Sec-Fetch-Site: cross-site` or `same-site`), or one with an `Origin` but no `Sec-Fetch-Site`, gets `403 {"error":"Forbidden"}`, clears nothing and logs a `policy_block` event (`reason: same_origin_<step>`).
- **Note:** the check relies on the browser's `Sec-Fetch-Site` header, which current browsers send over HTTPS and to `localhost`. On a plain-HTTP host name another site's link reaches this route, `/ssh/reauth` and `/ssh/force-reconnect` like a typed URL; serve the gateway over HTTPS.
- **Note:** `Clear-Site-Data` applies to the whole origin. The browser also deletes every other cookie for this host, including the WebSSH2 session cookie. Browsers honor the header only over HTTPS or on `localhost`.

### `/ssh/force-reconnect` - Force Re-authentication

- **URL:** `http(s)://your-webssh2-server/ssh/force-reconnect`
- **Method:** GET
- **Purpose:** Clears credentials and returns 401 Unauthorized
- **Behavior:** Drops the stored login; a recorded SSH login failure stays, so a cached Basic Auth header can't bring the credentials back. A request without a session stores none.
- **Response:** 401 Unauthorized with body: `"Authentication required"`
- **Who may call it:** the same requests as `/ssh/clear-credentials`; another site's request gets `403 {"error":"Forbidden"}` and clears nothing. A logout link or post-logout redirect from a portal or identity provider on another origin, including a sibling subdomain, is refused too; link users to a page of the gateway instead.

## Query Parameters

All routes support the following query parameters:

| Parameter          | Type    | Default     | Description                                           |
| ------------------ | ------- | ----------- | ----------------------------------------------------- |
| `port`             | integer | 22          | SSH port to connect to                                |
| `sshterm`          | string  | xterm-color | Terminal type                                         |
| `header`           | string  | -           | Header text override                                  |
| `headerBackground` | string  | green       | Header background color                               |
| `env`              | string  | -           | Comma-separated env pairs (e.g., `FOO:bar,BAR:baz`)   |

`env` is honored only on a request that also carries credentials (`/ssh/host/:host` with its own HTTP Basic Auth header, or `POST /ssh` with username and password in the body). Credentials filled in from `user.name`/`user.password` do not count. On `/ssh` without credentials and on `/telnet` routes it is ignored and clears env vars kept from an earlier login. A `GET /ssh` page, a `/telnet` page or a `POST /telnet` that another site sent (`Sec-Fetch-Site: cross-site` or `same-site`) ignores `env` and leaves the kept env vars as they are; `GET /ssh/host/:host` to an allowed target still clears them (above).

### Example with Query Parameters

```text
http://localhost:2222/ssh/host/example.com?port=2244&sshterm=xterm-256color&env=DEBUG:true,NODE_ENV:production
```

## Response Codes

| Code | Description                                       |
| ---- | ------------------------------------------------- |
| 200  | Success                                           |
| 302  | Redirect (for reauth)                             |
| 400  | Bad Request (invalid parameters)                  |
| 401  | Unauthorized (authentication required or failed)  |
| 404  | Not Found (invalid route)                         |
| 500  | Internal Server Error                             |
| 502  | Bad Gateway (SSH server unreachable)              |
| 504  | Gateway Timeout (SSH connection timed out)        |

## Error Response Format

WebSSH2 uses content negotiation to return appropriate error responses based on the client type.

### Browser Requests (Accept: text/html)

When a browser requests a page and an SSH error occurs, WebSSH2 returns a styled HTML error page with:

- Error title and description
- Host and port details
- "Try Again" button (for 401 authentication errors)

This provides a user-friendly experience instead of raw JSON.

### API Requests (Accept: application/json)

API clients receive JSON error responses:

```json
{
  "error": "Connection failed",
  "message": "Handshake failed: no matching key exchange algorithm",
  "host": "example.com",
  "port": 22
}
```

### Content Negotiation

The response format is determined by the `Accept` header:

- If `text/html` appears before `application/json` → HTML error page
- Otherwise → JSON response

**Examples:**

```bash
# Browser request - gets HTML error page
curl -H "Accept: text/html" \
  "http://localhost:2222/ssh/host/example.com"

# API request - gets JSON response
curl -H "Accept: application/json" \
  -u "user:pass" \
  "http://localhost:2222/ssh/host/example.com"
```

## Migration Guide

### From Basic Auth to POST Auth

**Old Method (Deprecated):**

```javascript
// Using Basic Auth
window.location.href = 'http://user:pass@server:2222/ssh/host/example.com';
```

**New Method (Recommended):**

```javascript
// Using POST Auth
fetch('/ssh', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    username: 'user',
    password: 'pass',
    host: 'example.com',
    port: 22
  })
});
```

## Security Considerations

1. **Always use HTTPS** in production to protect credentials in transit
2. **POST authentication** is more secure than Basic Auth
3. **Avoid embedding credentials** in URLs
4. **Use SSO integration** when possible for enterprise deployments
5. **Configure CORS properly** via `http.origins` configuration

## Telnet Routes

> **Telnet support is disabled by default.** Set `WEBSSH2_TELNET_ENABLED=true` or `telnet.enabled: true` in `config.json` to enable these routes. See [Configuration](../configuration/CONFIG-JSON.md) for all telnet options.

> **Security Warning:** Telnet transmits all data, including credentials, in plain text. Only use on trusted, isolated networks. Prefer SSH whenever possible.

### 1. `/telnet` - Interactive Login

- **URL:** `http(s)://your-webssh2-server/telnet`
- **Method:** GET
- **Features:**
  - Interactive login form (telnet-specific UI)
  - Security warning banner displayed to users
  - Expect-style authentication with configurable prompt patterns
  - SFTP and host key features hidden (SSH-only)

### 2. `/telnet/host/:host` - Host-Locked Mode

- **URL:** `http(s)://your-webssh2-server/telnet/host/:host`
- **Method:** GET
- **Features:**
  - Direct connection to a specific telnet host
  - Optional `port` parameter (e.g., `?port=2323`, default: 23)
  - Host is locked and cannot be changed by the user

### 3. `/telnet` - HTTP POST Auth

- **URL:** `http(s)://your-webssh2-server/telnet`
- **Method:** POST
- **Content-Type:** `application/json`
- **Features:**
  - SSO form submission for telnet connections
  - Same integration patterns as SSH POST auth
  - Credentials are never kept for a telnet auto-login: the telnet connection always prompts for them, and it never uses credentials the SSH routes kept in the session (see [Telnet Configuration](../configuration/CONFIG-JSON.md#telnet-configuration))

#### Request Body

```json
{
  "username": "string",
  "password": "string",
  "host": "string",
  "port": 23
}
```

### 4. `/telnet/host/:host` - POST with Host Locked

- **URL:** `http(s)://your-webssh2-server/telnet/host/:host`
- **Method:** POST
- **Features:**
  - SSO form submission with host pre-set
  - Host parameter locked from URL path

### 5. `/telnet/config` - Telnet Configuration Endpoint

- **URL:** `http(s)://your-webssh2-server/telnet/config`
- **Method:** GET
- **Purpose:** Exposes telnet server configuration to clients
- **Response:** JSON with `protocol`, `defaultPort`, and `term`

```json
{
  "protocol": "telnet",
  "defaultPort": 23,
  "term": "vt100"
}
```

### Telnet Query Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `port` | integer | 23 | Telnet port to connect to |
| `header` | string | - | Header text override |
| `headerBackground` | string | green | Header background color |

### Telnet Examples

```text
http://localhost:2222/telnet/host/192.168.1.1?port=2323
```

```bash
# Docker with telnet enabled
docker run --rm -p 2222:2222 \
  -e WEBSSH2_TELNET_ENABLED=true \
  ghcr.io/billchurch/webssh2:latest
```

## Related Documentation

- [Authentication Overview](../features/AUTHENTICATION.md)
- [WebSocket API](./WEBSOCKET-API.md)
- [URL Parameters](../configuration/URL-PARAMETERS.md)
- [SSO Integration](../features/SSO.md)
