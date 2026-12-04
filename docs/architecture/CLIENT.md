# Client Architecture

[← Back to Architecture](../architecture/) | [← Back to Documentation](../)

## Overview

The browser client is the `client/` npm workspace in this repository
(`@webssh2/client`, private, not published). It is a SolidJS single-page app
built with Vite and Tailwind CSS, using xterm.js for the terminal and
Socket.IO for the connection to the server.

`npm run build` builds the client into `dist/public` and then compiles the
server; the server serves that directory and nothing else. The client and
server are built, reviewed and released from the same commit.

> **History:** releases up to 6.1.0 shipped the client from a separate
> repository and npm package, `billchurch/webssh2_client`. It was imported as a snapshot of
> [webssh2_client@f17d468](https://github.com/billchurch/webssh2_client/commit/f17d4686e417068ca22df091675c138b8241dc22)
> ([#615](https://github.com/billchurch/webssh2/issues/615),
> [#620](https://github.com/billchurch/webssh2/pull/620)), and the server
> has served the in-repo build since
> [#624](https://github.com/billchurch/webssh2/pull/624). That repository
> is archived and read-only, keeping the client's earlier history, and the
> `webssh2_client` npm package is deprecated.

## Layout

```text
client/
├── client/src/                     # application source
│   ├── index.html                  # page template (built to client.htm)
│   ├── index.tsx, app.tsx          # entry point and root component
│   ├── vite.config.js              # build and dev server config
│   ├── build-info.mjs              # commit sha/date for the bundle banner
│   ├── components/                 # Terminal, LoginModal, TerminalSearch,
│   │                               # TerminalSettingsModal, MenuDropdown, ...
│   │   ├── prompts/                # server-driven prompts and toasts
│   │   └── sftp/                   # SFTP file browser
│   ├── lib/clipboard/              # clipboard integration
│   ├── lib/xterm-solid/            # SolidJS wrapper for xterm.js
│   ├── services/                   # socket, logging, sftp, host-key store
│   ├── stores/                     # SolidJS stores (config, terminal, prompts, sftp)
│   └── utils/                      # settings, keyboard capture, validation, ...
├── tests/                          # node --test suites (JSDOM, axe)
├── scripts/audit-gate.mjs          # client dependency audit gate
└── THEMES-NOTICES.md               # licence notices for the built-in themes
```

## Client-Server Communication

The server integrates with the client by:

1. **Serving static files** from `dist/public` (`client.htm`, the hashed
   `webssh2-*.js` and `webssh2-*.css` bundles, `favicon.ico`)
2. **Injecting configuration** into an inert JSON
   `<script type="application/json">` block in `client.htm`
3. **Carrying terminal I/O and control events** over Socket.IO at
   `/ssh/socket.io`
4. **Handling authentication** and session management

The events and payloads are in the [WebSocket API](../api/WEBSOCKET-API.md);
the sequence diagrams are in [System Flows](./FLOWS.md).

### Configuration Injection

The server passes runtime configuration to the client by injecting an inert
JSON data block into the served HTML page. This is the **only mechanism** and
is fully CSP-compatible: it survives a strict `script-src 'self'` policy
because the element is not an executable script:

```html
<script type="application/json" id="webssh2-config">
{
  "socket": { "path": "/ssh/socket.io" },
  "ssh": { "host": "example.com", "port": 22, "username": "user" },
  "header": { "text": "WebSSH2", "background": "green" }
}
</script>
```

The client reads this block at startup with `readInjectedConfig()`
(`client/client/src/utils/injected-config.ts`), which looks up
`document.getElementById('webssh2-config')` and parses its text content. In
development, Vite fills the block with a development config (see
[Development Setup](../development/SETUP.md)).

> **Removed in 6.0.0:** The legacy `window.webssh2Config` inline script is no
> longer filled in. A custom client must read the JSON data block. See
> [#588](https://github.com/billchurch/webssh2/issues/588).

### Shell output

Shell output arrives as binary frames (`ArrayBuffer`); exec output arrives as
strings. xterm.js accepts both, so the client writes a `Uint8Array` straight
to the terminal and decodes to text only for the session log:

```typescript
socket.on('data', (data) => {
  if (data instanceof ArrayBuffer) {
    term.write(new Uint8Array(data))
  } else {
    term.write(data)
  }
})

term.onData((data) => {
  socket.emit('data', data)
})
```

## Components

- **Terminal** (`components/Terminal.tsx`): owns the xterm.js instance
  through `lib/xterm-solid`, with the fit and search addons, clipboard
  integration and keyboard capture.
- **Login, settings and host-key dialogs**: `LoginModal`,
  `TerminalSettingsModal` and the `HostKey*` modals.
- **Menu** (`MenuDropdown.tsx`): session actions (logging, search, settings,
  reauth, replay credentials, SFTP).
- **Prompts** (`components/prompts/`): modals and toasts driven by the
  server's `prompt` event.
- **SFTP** (`components/sftp/`): the file browser and transfer list.

Client state lives in SolidJS stores in `stores/`. Terminal settings persist
in `localStorage` under `webssh2.settings.global` (see
[Client Features](../features/CLIENT-FEATURES.md#configuration-storage)).

### Clipboard internals

The clipboard features are custom event handlers, not
`@xterm/addon-clipboard` (that addon handles OSC 52 sequences, not
auto-copy).

- `lib/clipboard/terminal-clipboard-integration.ts`
  (`TerminalClipboardIntegration`) attaches the handlers: `mouseup` for
  auto-copy, `auxclick` for middle-click paste and `keydown` for the
  shortcuts. It keeps each handler as a property so it can remove them.
- `lib/clipboard/clipboard-manager.ts` (`ClipboardManager`) wraps the
  Clipboard API, handles permissions and shows the toast notifications.
- `utils/clipboard-compatibility.ts` checks for a secure context and Clipboard
  API support and reports browser-specific warnings.

The settings form uses `clipboardAutoSelectToCopy`,
`clipboardEnableMiddleClickPaste` and `clipboardEnableKeyboardShortcuts`;
these map to `autoSelectToClipboard`, `enableMiddleClickPaste` and
`enableKeyboardShortcuts` in `ClipboardSettings`. When the settings change:

1. `TerminalSettingsModal` saves them to `localStorage` and passes all
   settings, clipboard ones included, to its `onSave` callback.
2. `app.tsx` applies the terminal options with `actions.applySettings()` and
   the clipboard ones with `actions.clipboard.updateSettings()`.
3. `TerminalClipboardIntegration.updateSettings()` removes every handler and
   attaches only those for enabled features, so the change applies without a
   reload.

### Search internals

Search uses the xterm.js `SearchAddon`. `TerminalSearch.tsx` is the overlay;
`Terminal.tsx` exposes `findNext`, `findPrevious` and `clearDecorations`
through the terminal actions; `app.tsx` holds the global `Ctrl+F` / `⌘F`
handler (OS detection in `utils/os-detection.ts`) and calls
`preventDefault()` so the browser's own find bar stays closed.

- The addon fires `onDidChangeResults` only when decorations are enabled,
  so the match counter depends on them.
- Matches are drawn with borders only (gold for matches, orange-red for the
  active match). The background properties are omitted, not set to
  `'transparent'`: a background fill hides the text, and `'transparent'`
  makes xterm.js throw `css.toColor: Unsupported css format`.
- On close, the overlay clears the decorations and returns focus to the
  terminal inside `requestAnimationFrame`, after the DOM update.

### Debug logging

The client logs through the `debug` package under `webssh2-client:*`
namespaces (for example `webssh2-client:clipboard`,
`webssh2-client:socket-service`). Turn them on in the browser console:

```javascript
localStorage.setItem('debug', 'webssh2-client:*')
```

## Security

The server sends the CSP: as `Content-Security-Policy-Report-Only` by
default, or enforced as `Content-Security-Policy` when `csp.mode` says so. The
client is built to work under the enforced policy. The policy, its modes and its configuration are in
[SECURITY.md](../../SECURITY.md#content-security-policy-is-report-only-by-default).

- **Scripts:** `script-src 'self'`. Config arrives in the inert JSON block
  above, the HTML templates contain no inline scripts or inline event
  handlers, and the client uses no `eval()`, `new Function` or string timers.
  A page load produces no CSP report.
- **Styles:** `style-src` allows inline styles, because xterm.js sets inline
  style attributes. No untrusted CSS is injected; header colours are
  validated.
- **connect-src:** the server builds it from `'self'`, the CORS
  `http.origins` and any `csp.connectSrc` entries. For production, keep that
  list to the gateway's own origin. The policy is report-only by default
  until you enforce it.
- **DOM:** UI text uses `textContent`; terminal output renders through
  `xterm.write()` as text, never HTML. No link-provider or clipboard xterm
  addons are enabled. ESLint's `no-unsanitized` plugin and custom bans block
  `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, string
  timers and `new Function`.
- **URL parameters:** validated before use. URL-parameter config merging and
  URL-triggered auto-connect are handled only in
  `stores/config.ts` (`configWithUrlOverrides()`). URL parameters turn
  auto-connect on only when they give `host` and also a password or private
  key for an auth method the server allows. If the injected server config
  already sets `autoConnect: true`, that still applies when the URL gives
  only `host`, or gives credentials for a method the server does not allow.
- **No debugging globals:** production builds expose no socket or terminal
  manager on `window`/`globalThis`.
- **Remote tab titles:** see
  [Client Features](../features/CLIENT-FEATURES.md#security-features).

### Credential lifetime

The login payload (`password`, `privateKey`, `passphrase`) lives in two
places in browser memory: the socket service's stored form data
(`services/socket.ts`) and the LoginModal form signal. The client clears
them as follows:

| Event | Socket service payload | LoginModal secret fields |
| --- | --- | --- |
| Login modal closes (submit or cancel) | Kept for the login attempt | Cleared |
| Successful `auth_result`, reconnect not allowed | Cleared | Already cleared |
| Successful `auth_result`, `allowReconnect` is true | Kept, so Reconnect can log in again | Already cleared |
| `auth_result` failure (`auth_failed`) | Cleared; a retry sends a new payload | Already cleared |
| Server disconnect, reconnect not allowed | Cleared | Already cleared |
| Server disconnect, `allowReconnect` is true | Kept for Reconnect | Already cleared |
| `closeConnection()` (page unload, prompt disconnect) | Cleared | Already cleared |

- The server sends `allowReconnect` in the `permissions` event that follows
  a successful `auth_result`. The client decides whether to keep the payload
  only after it has both. If a later `permissions` event turns reconnect off,
  the client clears the payload then.
- Reconnect never keeps credentials for Basic Auth sessions, because those
  sessions have no Reconnect button.
- Credential replay (`allowReplay`, off by default) needs no client copy: the
  server replays the password the user supplied for the current connection,
  and never the server-configured `user.password` (also when the SSO
  middleware fills it in).
- Host, port and username stay in the login form so a retry needs only the
  secret again.
- No private key material is persisted; it is used only for the active
  session.

JavaScript strings cannot be wiped in place. Clearing drops the client's
references so the garbage collector can free them; it does not overwrite
memory. `client/tests/credential-lifetime.test.js` covers this table.

## Browser Compatibility

| Browser | Minimum Version | Notes |
| --- | --- | --- |
| Chrome | 88+ | Full support |
| Firefox | 85+ | Full support |
| Safari | 14+ | Full support |
| Edge | 88+ | Full support |
| Opera | 74+ | Full support |

The clipboard features need a secure context (HTTPS or `localhost`); see
[Client Features](../features/CLIENT-FEATURES.md#clipboard-integration).

## Related Documentation

- [Client Features](../features/CLIENT-FEATURES.md)
- [Development Setup](../development/SETUP.md)
- [Accessibility](../development/ACCESSIBILITY.md)
- [WebSocket API](../api/WEBSOCKET-API.md)
- [Terminal Theming](../features/THEMING.md)
- [Configuration](../configuration/OVERVIEW.md)
