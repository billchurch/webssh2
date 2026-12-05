# URL Parameters Configuration

[← Back to Configuration](../configuration/) | [← Back to Documentation](../)

## Overview

WebSSH2 supports configuration through URL query parameters, allowing you to customize connections without modifying server configuration. These parameters can be used with both `/ssh` and `/ssh/host/:host` routes.

## Supported Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `port` | integer | `ssh.port` (default 22) | SSH port to connect to |
| `sshterm` | string | `ssh.term` (default xterm-256color) | Terminal type for the SSH session |
| `header` | string | - | Override the header text |
| `headerBackground` | string | green | Header background color |
| `env` | string | - | Environment variables for SSH session |

### Credentials are not accepted in the URL

A page request (`GET /ssh`, `/ssh/host/:host`, `/telnet`,
`/telnet/host/:host`) whose query string has a `password`, `privateKey`
or `passphrase` parameter is refused with `400` and this JSON body:

```json
{ "error": "Credentials are not accepted in the URL. Remove password, privateKey and passphrase from the link and enter them in the login form, or send them with a POST from an allowed origin (see docs/configuration/URL-PARAMETERS.md)." }
```

The parameter counts even when its value is empty, and the gateway logs a
`policy_block` event (`reason: url_credentials`) with the parameter names
only. A link may still name `host`, `port`, `username` and the other
parameters above: the page then opens the login form with them filled in,
and the user types the password.

**Upgrade note (releases after 6.3.0).** Earlier releases accepted these
parameters and the bundled client logged in on load. Any link could
therefore log a visitor in to a host and account the link chose (login
CSRF): a GET navigation carries no `Origin`, so the origin check that
protects the credential POST routes
([ADR 0001](../adr/0001-origin-allowlist-for-credential-posts.md)) cannot
protect it. Replace such links with one of:

- a link without credentials (the user types them in the form);
- a `POST` to `/ssh` or `/ssh/host/:host` from your portal, with its origin
  in `http.allowedPostOrigins` (see [SSO](../features/SSO.md));
- HTTP Basic Auth on `/ssh/host/:host`, limited by
  `ssh.basicAuthAllowedHosts`.

See [ADR 0002](../adr/0002-new-features-are-opt-in.md), exception (g).

## Usage Examples

### Basic Connection

```text
http://localhost:2222/ssh/host/example.com
```

### Custom Port

```text
http://localhost:2222/ssh/host/example.com?port=2244
```

### Multiple Parameters

```text
http://localhost:2222/ssh/host/example.com?port=2244&sshterm=xterm-256color
```

### With Interactive Login

```text
http://localhost:2222/ssh?port=22&header=Production%20Server
```

## Parameter Details

### Port

Specifies the SSH port on the target server.

```text
?port=2222
?port=8022
```

**Note:** Must be an integer from 1 to 65535, written as decimal digits. Anything else (`22abc`, `22.5`, `0`, `70000`) gets HTTP 400 `Invalid port`; it is never truncated or clamped. When omitted, the server's `ssh.port` is used.

### SSH Terminal Type

Sets the terminal type for the SSH session. This affects how the terminal displays colors and special characters. When omitted, the server's `ssh.term` setting (`WEBSSH2_SSH_TERM`, default `xterm-256color`) is used for both manual and auto-connect sessions. A value that does not match `^[A-Za-z0-9._+-]{1,64}$` is ignored (and logged), and `ssh.term` is used instead.

Common values:

- `xterm-256color` (default, 256 color support)
- `xterm-color`
- `xterm`
- `vt100`
- `linux`
- `screen`
- `screen-256color`

```text
?sshterm=xterm-256color
```

### Header Customization

The header bar displays an optional label above the terminal.
Two URL parameters control it:

- `header` — display text (max 100 characters, control characters stripped)
- `headerBackground` — CSS color for the bar background.
  Validated against `^[a-zA-Z0-9#(),.\s-]+$`.
  Hex (`#ff00aa`), rgb/rgba (`rgb(0, 0, 0)`), named colors
  (`red`, `transparent`) are accepted. Invalid values fall back to `#000`.

#### Header and Background Usage

Override the default header text shown at the top of the terminal:

```text
?header=Development%20Server
?header=WebSSH2%20-%20Production
```

**Note:** Use URL encoding for spaces and special characters.

##### Examples

```text
?header=Production&headerBackground=#dc2626
?header=Staging&headerBackground=rgb(59,130,246)
?headerBackground=transparent
```

For gradients, animation, or layout customization beyond a solid background
color, use the terminal theming feature.

#### Migrating from `headerStyle`

The `headerStyle` URL parameter and `header.color` POST field were removed in
[issue #102](https://github.com/billchurch/webssh2_client/issues/102).
Both are now silently ignored. To replace them:

| Old usage | Replacement |
| --- | --- |
| Solid background color (`headerStyle=bg-red-600`) | `?headerBackground=#dc2626` or `WEBSSH2_HEADER_BACKGROUND` |
| Custom text (`headerStyle=...` with no color intent) | `?header=Production` or `WEBSSH2_HEADER_TEXT` |
| Gradients / animation / advanced layout | Terminal theming |
| `header.color` POST field | `header.background` POST (validated CSS color) |

These parameters were non-functional in shipped releases prior to
[`webssh2#519`](https://github.com/billchurch/webssh2/pull/519),
so this change has no behavior impact on production deployments
that already relied on what was rendered.

### Environment Variables

Pass environment variables to the SSH session:

```text
?env=DEBUG:true
?env=NODE_ENV:production,DEBUG:true
?env=FOO:bar,BAR:baz,QUX:123
```

Format: `KEY:value,KEY2:value2`

**Important:**

- Variable names must match the pattern `^[A-Z][A-Z0-9_]*$`
- Values cannot contain shell special characters
- SSH server must allow variables via `AcceptEnv`
- `env` is accepted only on a request that also carries credentials (`/ssh/host/...` with HTTP Basic Auth, or a POST login). On `/ssh` without credentials and on `/telnet` routes it is ignored, and any env vars kept from an earlier login are cleared
- On `/ssh/host/...` pages that log in by themselves (HTTP Basic Auth, or the server-configured `user.*` credentials), `env` and the header parameters are read only when the browser says the request came from a gateway page or from the user (`Sec-Fetch-Site: same-origin` or `none`). Requests without `Sec-Fetch-Site` lose them: non-browser clients, and browsers on a gateway served over plain HTTP under a host name (browsers send Fetch Metadata only to HTTPS, `localhost` and loopback addresses). To pass `env` by URL on these pages, serve the gateway over HTTPS (or use it on `localhost`); a credential POST can still carry `env` in its body. A link on another site still opens the page and logs in, without them: a browser resends cached Basic Auth credentials on any navigation, so the link must not choose the session's environment or header text
- If the operator sets `ssh.envAllowlist`, only listed names are forwarded
- See [Environment Forwarding](../features/ENVIRONMENT-FORWARDING.md) for details

## Complex Examples

### Development Environment

```text
http://localhost:2222/ssh/host/dev-server?port=22&sshterm=xterm-256color&header=DEV&headerBackground=orange&env=NODE_ENV:development,DEBUG:*
```

### Production Server with Custom Styling

```text
http://localhost:2222/ssh/host/prod-server?header=PRODUCTION&headerBackground=%23dc2626
```

### Testing Environment with Debugging

```text
http://localhost:2222/ssh/host/test-server?port=2244&env=DEBUG:webssh2:*,LOG_LEVEL:debug&header=TEST%20SERVER&headerBackground=%23FFA500
```

## URL Encoding

Special characters must be URL-encoded:

| Character | Encoded |
|-----------|---------|
| Space | `%20` |
| `#` | `%23` |
| `:` | `%3A` |
| `;` | `%3B` |
| `=` | `%3D` |
| `&` | `%26` |

### Encoding Examples

Original: `color: white; font-weight: bold`
Encoded: `color:%20white;%20font-weight:%20bold`

Original: `#FF5733`
Encoded: `%23FF5733`

## Best Practices

1. **Use URL encoding** for all special characters
2. **Test terminal types** to ensure compatibility with your applications
3. **Limit header text length** to avoid UI issues
4. **Validate environment variables** match server's `AcceptEnv` configuration
5. **Use HTTPS** in production to protect URL parameters

## Common Issues

### Parameters Not Applied

- Ensure proper URL encoding
- Check parameter names are spelled correctly
- Verify values are in the correct format

### Environment Variables Not Working

- Check SSH server's `AcceptEnv` configuration
- Verify variable name format (uppercase, alphanumeric)
- Ensure no shell special characters in values

### Header Styling Issues

- URL-encode all CSS properties
- Use valid CSS syntax
- Test color values in different formats

## Security Considerations

1. **URL parameters are visible** in browser history and server logs
2. **Credentials in the URL are refused** (`password`, `privateKey`, `passphrase`; see above)
3. **Use POST authentication** for credentials
4. **Configure allowlists** for environment variables
5. **Validate all inputs** on the server side
6. **The host in `/ssh/host/:host` is not a security boundary.** It opens the client in host-locked mode (`lockedHost`/`lockedPort`), which is a browser convenience: the server does not enforce it on later logins. Server-configured credentials stay pinned to `ssh.host`/`ssh.port` ([#586](https://github.com/billchurch/webssh2/issues/586)), Basic Auth credentials auto-connect only to targets `ssh.basicAuthAllowedHosts` allows (see [Basic Auth Allowed Hosts](./CONFIG-JSON.md#basic-auth-allowed-hosts-sshbasicauthallowedhosts)), and `ssh.allowedSubnets`, once set, is the access control for where anyone can connect (empty, the default, allows any host)

## Related Documentation

- [Environment Forwarding](../features/ENVIRONMENT-FORWARDING.md)
- [Routes API](../api/ROUTES.md)
- [Configuration Overview](./OVERVIEW.md)
- [Environment Variables](./ENVIRONMENT-VARIABLES.md)
