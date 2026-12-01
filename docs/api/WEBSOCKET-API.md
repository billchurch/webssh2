# WebSSH2 Server API Documentation

## Overview

The WebSSH2 server provides a WebSocket interface for establishing SSH connections. This API documentation outlines the events and data structures used for communication between the client and the server.

The server uses Socket.IO 4 (`socket.io` 4.8) on Node.js 22 or later, and the bundled client (`client/`) uses `socket.io-client` 4.8. Any Socket.IO 4 client can connect.

The event names and payload types are defined in `app/types/contracts/v1/socket.ts`.

## Connection

The server uses Socket.IO for real-time communication. Connect to the WebSocket server at the same host and port as the HTTP server, with the path `/ssh/socket.io`.

## Events

### Server to Client Events

1. `authentication`
   - Emitted to request authentication or provide authentication results.
   - Payload:
     ```javascript
     {
       action: string, // "request_auth" or "auth_result"
       success?: boolean, // Only present for "auth_result"
       message?: string // Error message if authentication fails
     }
     ```

2. `permissions`
   - Emitted after successful authentication to provide allowed actions.
   - Payload:
     ```javascript
     {
       autoLog: boolean,
       allowReplay: boolean,
       allowReconnect: boolean,
       allowReauth: boolean
     }
     ```

3. `getTerminal`
   - Emitted to request terminal specifications from the client.
   - Payload: `true`

4. `data`
   - Emitted when there's output from the SSH session.
   - Payload: `string | Buffer`
     - **Shell data** is emitted as a raw `Buffer`. Socket.IO 4.x automatically sends Buffers as WebSocket binary frames, avoiding the overhead of UTF-8 string conversion and JSON serialization. The client receives this as an `ArrayBuffer`.
     - **Exec data** (from the `exec` channel) is emitted as a `string` (UTF-8 encoded), since exec output is already a string from SSH2 and is not a high-throughput path.
   - Client handling: Convert `ArrayBuffer` to `Uint8Array` and pass directly to `xterm.js` `Terminal.write()`, which natively accepts `Uint8Array`. Only decode to string (with `TextDecoder`) when text is needed, such as for session logging.

5. `ssherror`
   - Emitted when an SSH-related error occurs.
   - Payload: `string` (Error message)

6. `updateUI`
   - Emitted to update specific UI elements.
   - Payload:
     ```javascript
     {
       element: string, // UI element identifier
       value: any // New value for the element
     }
     ```

### Client to Server Events

1. `authenticate`
   - Emit this event to provide authentication credentials.
   - Payload:
     ```javascript
     {
       username: string,
       password: string,
       host: string,
       port: number,
       term?: string, // Optional terminal type
       cols?: number, // Optional terminal columns (added for early dimension setup)
       rows?: number, // Optional terminal rows (added for early dimension setup)
       forwardAllKeyboardInteractivePrompts?: boolean // When true, all keyboard-interactive prompts are forwarded to client
     }
     ```
   - The `forwardAllKeyboardInteractivePrompts` option bypasses the automatic password handling for keyboard-interactive auth. When set to `true`, all prompts (including password prompts) will be forwarded to the client for user input. This is useful for debugging or when explicit user interaction is required.

2. `terminal`
   - Emit this event to provide terminal dimensions.
   - Payload:
     ```javascript
     {
       cols: number,
       rows: number
     }
     ```
   - Note: Terminal type (`term`) is managed server-side based on authentication parameters or server configuration.

3. `data`
   - Emit this event to send user input to the SSH session.
   - Payload: `string` (UTF-8 encoded user input)

4. `resize`
   - Emit this event when the terminal size changes.
   - Payload:
     ```javascript
     {
       cols: number,
       rows: number
     }
     ```

5. `control`
   - Emit this event for special control commands.
   - Payload: `string` ("replayCredentials" or "reauth")

6. `disconnect`
   - Emit this event to close the connection.
   - No payload required

## Authentication Flow

1. The server emits `authentication` with `action: "request_auth"`.
2. The client emits `authenticate` with credentials.
3. For keyboard-interactive authentication, the server may emit multiple `prompt` events:
   - Each prompt contains fields for user input (password or text fields)
   - The client should display these prompts and collect user responses
   - The client responds via `prompt-response` with the user's answers
   - This loop continues until authentication completes
4. The server emits `authentication` with `action: "auth_result"` and `success: true/false`.

### Keyboard-Interactive Behavior

By default:
- **First round**: If all prompts contain "password", the server auto-responds with the stored password
- **Subsequent rounds**: All prompts are forwarded to the client (e.g., 2FA verification codes)

This behavior can be overridden:
- Set `forwardAllKeyboardInteractivePrompts: true` in the authenticate payload to forward all prompts
- Or configure `alwaysSendKeyboardInteractivePrompts: true` on the server

## Establishing SSH Session

1. After successful authentication, the server emits `getTerminal`.
2. The client emits `terminal` with terminal dimensions (cols/rows only).
3. The server uses terminal type from authentication parameters or server defaults.
4. The server establishes the SSH connection and starts emitting `data` events with terminal output.
5. The client can now send `data` events with user input.

## Error Handling

- The client should listen for `ssherror` events and handle them appropriately (e.g., displaying error messages to the user).
- The server validates every client event payload before acting on it. String fields have length limits (username and host 256, password and passphrase 4096, private key 65536, terminal type 64, exec command 65536 characters), and `rows`/`cols` must be integers from 1 to 9999. In the `terminal` event, a dimension of `0` means "not measured yet" and the server default applies.
- The server answers an invalid payload as follows; the reason never repeats the submitted value:

  | Event | Reply |
  | --- | --- |
  | `authenticate` | `authentication` with `action: "auth_result"`, `success: false`, `message: "Invalid credentials"` |
  | `terminal`, `resize`, `data`, `exec`, `control`, `prompt-response` | `ssherror` with the message `Invalid <event> payload: <reason>` |
  | `sftp-*` | `sftp-error` with `code: "SFTP_INVALID_REQUEST"` (or `SFTP_NOT_ENABLED` when SFTP is off) |
  | `hostkey:verify-response` | No reply; the server treats it as a rejected host key |

- Length limits apply to the string as sent, before any trimming. Keyboard-interactive `responses` sent with `authenticate` get the same username and password limits, and rejection reasons are capped at 200 characters.

## UI Updates

- The client should listen for `updateUI` events and update the corresponding UI elements.

## Prompts

The server can ask the client for input, a confirmation or an
acknowledgement, or show a non-blocking toast, with the `prompt` event. The
client answers dialogs with `prompt-response`. The server uses this for
keyboard-interactive rounds and other server-driven dialogs; the client
renders them in `client/client/src/components/prompts/`.

### Events

- **Server → client `prompt`**: a `PromptPayload` (below). The server's
  contract allows an acknowledgement callback (`{ received: true }`); the
  bundled client does not call it.
- **Client → server `prompt-response`**: a `PromptResponsePayload`. The
  server validates it like any other event (see
  [Error Handling](#error-handling)).

```javascript
// Server
socket.emit('prompt', {
  id: 'example-1',
  type: 'confirm',
  title: 'Confirm Action',
  message: 'Are you sure you want to proceed?',
  buttons: [
    { action: 'cancel', label: 'Cancel', variant: 'secondary' },
    { action: 'confirm', label: 'Confirm', variant: 'primary', default: true }
  ]
})

socket.on('prompt-response', (response) => {
  // { id: 'example-1', action: 'confirm' } or { ..., action: 'cancel' }
})
```

### Prompt types

| Type | Behaviour |
| --- | --- |
| `input` | Modal with text or password fields; the response carries `inputs` keyed by input `id` |
| `confirm` | Modal with a choice of buttons |
| `notice` | Informational modal |
| `toast` | Non-blocking notification in the bottom-right corner; closes on its button, by swipe on touch devices, or after `timeout` |

Any modal (`input`, `confirm` or `notice`) without `buttons` gets a single
`OK` button.

An `input` prompt and its response:

```javascript
socket.emit('prompt', {
  id: 'passphrase-1',
  type: 'input',
  title: 'SSH Key Passphrase',
  message: 'Enter passphrase for key: ~/.ssh/id_rsa',
  icon: 'Key',
  severity: 'warning',
  inputs: [
    { id: 'passphrase', label: 'Passphrase', type: 'password', required: true }
  ],
  buttons: [
    { action: 'cancel', label: 'Cancel', variant: 'secondary' },
    { action: 'unlock', label: 'Unlock', variant: 'primary', default: true }
  ],
  closeOnBackdrop: false
})

// Response: { id: 'passphrase-1', action: 'unlock', inputs: { passphrase: '...' } }
```

A toast:

```javascript
socket.emit('prompt', {
  id: 'upload-1',
  type: 'toast',
  title: 'Upload complete: document.pdf',
  severity: 'success',
  timeout: 3000
})
```

### `PromptPayload`

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Unique identifier, echoed in the response |
| `type` | `'input' \| 'confirm' \| 'notice' \| 'toast'` | Yes | Prompt type |
| `title` | `string` | Yes | Title text |
| `message` | `string` | No | Body text |
| `buttons` | `PromptButton[]` | No | Action buttons |
| `inputs` | `PromptInput[]` | No | Input fields (`type: 'input'` only) |
| `severity` | `'info' \| 'warning' \| 'error' \| 'success'` | No | Styling (default `'info'`) |
| `icon` | `string` | No | Icon name from the client's registry |
| `autoFocus` | `boolean` | No | Focus the first input (default `true`) |
| `timeout` | `number` | No | Time in ms before the prompt closes. Toasts default to 5000 in the client and are always dismissed after it; the server's default for modals is 300000, answered with action `'timeout'` |
| `closeOnBackdrop` | `boolean` | No | Allow a backdrop click to close (default `true`) |
| `sound` | `boolean` | No | Set `false` to silence a prompt (client-side; not in the server's contract type) |

`PromptButton`:

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | `string` | Yes | Action identifier, returned in the response |
| `label` | `string` | Yes | Button text |
| `variant` | `'primary' \| 'secondary' \| 'danger'` | No | Button style |
| `default` | `boolean` | No | Activated by Enter (client-side only) |

`PromptInput`:

| Property | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Input identifier, the key in the response's `inputs` |
| `label` | `string` | Yes | Input label |
| `type` | `'text' \| 'password' \| 'textarea'` | Yes | Input type; the bundled client supports `text` and `password` only |
| `placeholder` | `string` | No | Placeholder text |
| `required` | `boolean` | No | Must be filled in |
| `value` | `string` | No | Initial value |

`PromptResponsePayload`:

| Property | Type | Description |
| --- | --- | --- |
| `id` | `string` | The prompt's `id` |
| `action` | `string` | The button's `action`, or `'dismissed'` or `'timeout'` |
| `inputs` | `Record<string, string>` | Input values (`type: 'input'` only) |

### Icons and severity

Icons come from a static registry of [Lucide icons](https://lucide.dev/icons/),
so a name can't load an external resource. Common names: `Info`,
`TriangleAlert`, `CircleAlert`, `CircleCheckBig`, `Lock`, `Key`, `Trash2`,
`Download`, `Upload`, `WifiOff`, `Shield`, `Terminal`. An unknown name falls
back to the severity's icon: `info` → `Info`, `warning` → `TriangleAlert`,
`error` → `CircleAlert`, `success` → `CircleCheckBig`. The severity also sets
the icon and border colour (blue, yellow, red, green).

### Client behaviour

- **Rate limit:** the client accepts at most 5 prompts (modals and toasts
  together) per second and drops the rest.
- **Circuit breaker:** every prompt the client receives counts, accepted or
  dropped. The 10th within one second trips the breaker: the client shows
  "Too many prompts received. Possible attack detected. Please reconnect.",
  disconnects, and rejects every later prompt until it reconnects.
- **Queues:** up to 3 modals wait behind the open one; a modal that arrives
  when the queue is full is dropped. Up to 5 toasts show at once; a new toast
  replaces the oldest.
- **Rendering:** all prompt text is rendered as text through SolidJS, never
  as HTML.
- **Keyboard:** `Tab` / `Shift+Tab` move between inputs and buttons; `Enter`
  activates the `default` button, or else the first `primary` one; `Escape` closes the prompt when
  `closeOnBackdrop` is true. `Ctrl+Shift+Escape` always closes every prompt.
- **Focus trap safety:** modals trap focus. If a modal can't otherwise be
  closed (`closeOnBackdrop: false`), backdrop click and `Escape` are enabled
  after 5 seconds, with a hint saying so.
- **Sound:** a prompt or toast with a `severity` plays a synthesized tone,
  unless it sets `sound: false`, when the user has prompt sounds turned on
  (off by default) and that severity enabled. The preference is part of the
  terminal settings (`promptSounds` in `webssh2.settings.global`).

## Best Practices

1. Handle connection errors and implement reconnection logic.
2. Implement proper error handling and user feedback.
3. Securely manage authentication credentials.
4. Handle terminal resizing appropriately.
5. Implement support for special control commands (replay credentials, reauthentication).
