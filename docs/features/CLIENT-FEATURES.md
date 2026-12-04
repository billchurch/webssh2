# WebSSH2 Client Features

The browser client is built from `client/` in this repository; see
[Client Architecture](../architecture/CLIENT.md) for how it is put together.

## Terminal Emulation

WebSSH2 provides a full-featured web-based terminal emulator using xterm.js with comprehensive functionality.

### Core Terminal Features

- **xterm.js Integration**: Full terminal emulation with ANSI color support
- **Terminal Type Support**: Configurable terminal type (default: xterm-color)
- **Responsive Design**: Automatically adjusts to window size changes
- **Mouse Support**: Full terminal mouse interaction support
- **Session Logging**: Download terminal session logs for audit/review (see [Session Logging](#session-logging))

## Search Functionality

The terminal includes powerful search capabilities for finding text within the terminal output.

### Search Features

- **Real-time Search**: Live match highlighting as you type
- **Search Options**:
  - Case-sensitive search toggle
  - Regular expression support
  - Whole word matching
- **Match Navigation**:
  - Match counter showing current/total matches
  - Navigate with Enter/Shift+Enter
  - Arrow buttons for match navigation
  - F3/Shift+F3 for quick navigation
- **Keyboard Shortcuts**:
  - Windows/Linux: `Ctrl+F` to open search
  - macOS: `⌘F` to open search
  - The menu also has a Search item, showing the shortcut for your OS
- **Highlighting**: Matches get a gold border and the active match an
  orange-red one, also marked in the scrollbar. Borders, not fills, keep the
  text readable with any theme.
- **Closing**: `Escape` closes search, clears the highlights and returns focus
  to the terminal.

## Clipboard Integration

WebSSH2 includes advanced clipboard features similar to traditional terminal emulators like PuTTY and tmux.

### Auto-copy Feature

- **Automatic Selection Copy**: Text selected with the mouse is automatically copied to the system clipboard
- **Terminal-like Behavior**: Similar to tmux or PuTTY auto-copy functionality
- **Configurable**: Can be enabled/disabled in Terminal Settings
- **Visual Feedback**: Toast notifications confirm copy operations

### Paste Options

- **Middle-click Paste**: Paste clipboard contents with middle mouse button
- **Keyboard Shortcuts**:
  - Windows/Linux: `Ctrl+Shift+V` to paste
  - macOS: `⌘+Shift+V` to paste
- **Right-click Context Menu**: Alternative paste method
- **Configurable**: All paste methods can be enabled/disabled

### Copy Options

- **Selection Copy**: Select text to copy (when auto-copy enabled)
- **Keyboard Shortcuts**:
  - Windows/Linux: `Ctrl+Shift+C` to copy
  - macOS: `⌘+Shift+C` to copy
- **Browser Compatibility**: Automatic detection with fallback mechanisms

### Clipboard Settings

All clipboard features can be configured through:

1. **Terminal Settings Modal**: Access from the menu to toggle features
2. **LocalStorage Configuration**: Programmatic control via JavaScript
3. **Default Settings**:
   - `clipboardAutoSelectToCopy`: true (auto-copy enabled)
   - `clipboardEnableMiddleClickPaste`: true (middle-click enabled)
   - `clipboardEnableKeyboardShortcuts`: true (shortcuts enabled)

Clipboard settings take effect at once, without a page reload. Auto-copy
also works with double-click (word) and triple-click (line) selections.

### Browser Requirements

- **Secure Context**: HTTPS or localhost required for clipboard API
- **Permissions**: Browser may require clipboard permissions
- **Compatibility**: Modern browser with Clipboard API support
- **Fallback**: Graceful degradation for older browsers

| Feature | Chrome | Firefox | Safari | Edge |
| --- | --- | --- | --- | --- |
| Auto-copy | ✅ | ✅\* | ⚠️ | ✅ |
| Middle-click paste | ✅ | ✅ | ❌\*\* | ✅ |
| Keyboard shortcuts | ✅ | ✅ | ✅ | ✅ |

\* Firefox may need `dom.events.asyncClipboard` enabled in `about:config`.
\*\* Safari has no middle-click paste; use `⌘V` instead.

### Clipboard Troubleshooting

- **Nothing copies or pastes over HTTP:** the Clipboard API needs a secure
  context. Use HTTPS or `localhost`.
- **Middle-click does nothing:** check the mouse has a middle button (on some
  trackpads, a three-finger click); `Shift+Insert` is an alternative.
- **Auto-copy does nothing:** check the browser console and the clipboard
  permission; a manual copy first can trigger the permission prompt. Client
  debug logging for the clipboard is `localStorage.debug = 'webssh2-client:clipboard'`.
- **Selection is hard to see:** adjust the selection colour in the terminal
  theme.

## Terminal Customization

### Terminal Settings

Open the settings dialog from the menu (☰, bottom left) → Settings during a
session, or with the Options button in the login dialog.

| Setting | Values | Default |
| --- | --- | --- |
| Font size | 8 to 72 pixels | 14 |
| Font family | Any CSS font list | `courier-new, courier, monospace` |
| Cursor blink | On / Off | On |
| Scrollback | 1 to 200000 lines | 10000 |
| Tab stop width | 1 to 100 spaces | 8 |
| Bell style | Sound / None | None |
| Theme | Built-in or operator themes, when theming is on | Default |
| Clipboard options | See [Clipboard Settings](#clipboard-settings) | All on |
| Keyboard capture | See [Keyboard Capture](../client/KEYBOARD_CAPTURE.md) | Off |
| Shift+Enter newline | Sends `ESC`+`CR` instead of `CR` | Off |

- **Save** applies the settings at once, for this and later sessions;
  **Cancel** closes the dialog without saving.
- **Shift+Enter newline** lets TUIs such as AI coding assistants tell
  "insert newline" from "submit"
  ([#497](https://github.com/billchurch/webssh2/issues/497)). The server can
  set a deployment-wide default with `options.terminal.shiftEnterNewline`;
  a choice made in the dialog overrides it.
- Themes are covered in [Terminal Theming](./THEMING.md).
- Settings are stored per browser (see
  [Configuration Storage](#configuration-storage)). To reset them, clear the
  site's `localStorage` and reload.

### Layout Options

- **Header Display**: Customizable header with text and styling
- **Window Management**: Responsive terminal sizing
- **Full-screen Support**: Maximize terminal view

## Authentication Features

### Supported Methods

- **Password Authentication**: Standard username/password
- **Private Key Authentication**: SSH key-based login
- **Keyboard-Interactive**: Support for 2FA and MFA
- **Credential Replay**: Automatic reauthentication support

### Private Keys in the Login Dialog

- Open the "Add SSH Key" section to paste a PEM key or upload a `.pem` or
  `.key` file, with an optional passphrase for an encrypted key.
- The key is checked for the standard and encrypted formats before use.
- The dialog shows only the methods in the server's `allowedAuthMethods`
  (from `/ssh/config`); fields for other methods are ignored. If that
  endpoint can't be reached, the client falls back to showing every method.
- Key material is never stored; it is used only for the active session.

### Reauth and Credential Replay

When the server allows them (the `permissions` event), the menu offers:

- **Switch User** (reauth): log in again, as the same or another user.
- **Credentials** (credential replay): the server types the session's
  password, followed by a newline, into the active shell, for prompts such as
  `sudo`. It is off by default; it needs `options.allowReplay` and a
  password the user supplied for the current connection (never
  the server-configured `user.password`, even when SSO fills it in). The line ending is `\r\n`
  when `options.replayCRLF` is set.

### Keyboard-Interactive

When the SSH server asks for keyboard-interactive input, the client shows the
server's prompts in a dialog and sends back the answers, for as many rounds
as the server needs (for example a password, then a one-time code). See
[Keyboard Interactive](./KEYBOARD-INTERACTIVE.md).

### Security Features

- **Encrypted Communication**: WebSocket over TLS (WSS)
- **Session Isolation**: Secure session management
- **No Credential Storage**: Credentials not persisted client-side; how long
  they stay in memory is in
  [Client Architecture](../architecture/CLIENT.md#credential-lifetime)
- **Safe rendering**: UI text uses `textContent`, and terminal output renders
  through xterm.js as text, never HTML
- **Strict CSP**: the page works under `script-src 'self'` with no inline
  scripts (see [Client Architecture](../architecture/CLIENT.md#security))
- **Validated input**: URL parameters and form input are validated before use
- **Remote tab titles**: the remote host can set the browser tab title with
  the OSC 0/2 title sequences. The title always starts with the fixed prefix
  `WebSSH2: `. Control characters (C0/C1) and bidi override characters
  (U+202A–U+202E, U+2066–U+2069) are removed, the result is trimmed and cut
  to 80 characters, and an empty result restores the default `WebSSH2` title.

## URL Parameters

The client supports extensive URL parameter configuration:

### Connection Parameters

- `host`: SSH server hostname
- `port`: SSH server port (default: 22)
- `username`: SSH username (optional)
- `sshterm`: Terminal type (default: xterm-color)

### Header Customization

- `header`: Header text to display
- `headerBackground` — CSS color for the header bar background.
  Accepts hex (`#ff00aa`), rgb/rgba functions, named colors
  (`red`, `transparent`). Strings matching attack patterns
  (Tailwind classes, CSS injection payloads) are rejected.

See [URL Parameters Documentation](../configuration/URL-PARAMETERS.md) for detailed header styling options.

## Keyboard Shortcuts

### Terminal Control

- **Copy**: `Ctrl+Shift+C` (Windows/Linux) or `⌘+Shift+C` (macOS)
- **Paste**: `Ctrl+Shift+V` (Windows/Linux) or `⌘+Shift+V` (macOS)
- **Search**: `Ctrl+F` (Windows/Linux) or `⌘F` (macOS)
- **Find Next**: `F3` or `Enter` in search
- **Find Previous**: `Shift+F3` or `Shift+Enter` in search

### Session Management

- **Disconnect**: Available through menu
- **Download Log**: Export session history
- **Settings**: Access terminal configuration

## Session Logging

- Start and stop logging from the menu (☰) → Start Log / Stop Log. While a
  log exists, Download Log and Clear Log are available.
- While logging, output is appended to `localStorage.webssh2_session_log`,
  with its start time in `localStorage.webssh2_session_log_date`.
- The log stays in `localStorage`, across browser sessions, until you
  download or clear it. It is plain text, so download or clear it on shared
  computers. When the page loads, the client offers to download a log left
  from before.
- **Size limit:** the stored log is capped at about 4 MB (4 × 1024 × 1024
  characters), below the usual ~5 MB `localStorage` quota. The cap covers the
  whole log, closing lines included, and holds when several tabs log in the
  same browser. At the cap, or if the browser refuses to store more, logging
  stops: the menu shows Start Log again, a line marks where the log was cut
  off, and a notice says the log is full. The log up to that point stays
  available to download; logging can start again once it is downloaded or
  cleared. The log is never rotated.
- Download Log downloads at once and, on success, clears the stored log.

## Configuration Storage

### LocalStorage Settings

Settings are persisted in browser localStorage under `webssh2.settings.global`; the chosen theme is kept separately under `webssh2.theming`:

```javascript
{
  // Terminal appearance
  fontSize: 14,
  fontFamily: 'courier-new, courier, monospace',
  cursorBlink: true,
  scrollback: 10000,
  tabStopWidth: 8,
  bellStyle: 'none',
  
  // Clipboard behavior
  clipboardAutoSelectToCopy: true,
  clipboardEnableMiddleClickPaste: true,
  clipboardEnableKeyboardShortcuts: true,
  
  // Keyboard
  shiftEnterNewline: false
}
```

### Programmatic Configuration

```javascript
// Read current settings
const settings = JSON.parse(
  localStorage.getItem('webssh2.settings.global') || '{}'
)

// Update settings
settings.fontSize = 16
settings.clipboardAutoSelectToCopy = false

// Save settings
localStorage.setItem('webssh2.settings.global', JSON.stringify(settings))
```

## Performance Features

- **Efficient Rendering**: Hardware-accelerated terminal rendering
- **WebSocket Optimization**: Binary frame support for better performance
- **Lazy Loading**: Resources loaded on demand
- **Memory Management**: Automatic scrollback buffer management

## Accessibility

The client aims at WCAG 2.2 AA; the review guide and checklist are in
[Accessibility](../development/ACCESSIBILITY.md).

- **Screen Reader Support**: Basic compatibility with assistive technologies
- **Keyboard Navigation**: Full keyboard control without mouse
- **High Contrast**: Support for system high-contrast modes
- **Zoom Support**: Terminal scales with browser zoom

## Browser Compatibility

### Minimum Requirements

- **Chrome/Edge**: Version 90+
- **Firefox**: Version 88+
- **Safari**: Version 14+
- **Opera**: Version 76+

### Required Features

- WebSocket support
- ES6/ES2015+ JavaScript
- Clipboard API (for clipboard features)
- LocalStorage API
- CSS Grid and Flexbox

## File Transfer

WebSSH2 includes integrated SFTP support for file uploads and downloads directly through the web interface.

### Features

- **File Browser**: Graphical directory navigation
- **Upload**: Drag-and-drop or file picker upload
- **Download**: One-click file downloads
- **Directory Operations**: Create and delete folders
- **Progress Tracking**: Real-time transfer progress

- **Listing limits**: a directory listing keeps at most 10,000 entries; with
  more, the banner shows "Showing first 10,000 entries" (use the terminal for
  the rest). Names are shown cut to 255 characters, ending in "…", with the
  full name on hover; operations always use the full name.

See [SFTP Documentation](./SFTP.md) for complete details.

## Known Limitations

1. **Clipboard Security**: Some browsers restrict clipboard access without user interaction
2. **Mobile Support**: Limited functionality on mobile devices
3. **Multiple Sessions**: Each browser tab is a separate session

## Troubleshooting

For common issues and solutions, see:

- [Troubleshooting Guide](../reference/TROUBLESHOOTING.md)
- [Browser Clipboard Issues](../reference/TROUBLESHOOTING.md#copypaste-not-working)
