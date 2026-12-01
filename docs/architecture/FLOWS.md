# Application Flow

## Production Flow

```mermaid
sequenceDiagram
    participant Client
    participant Express
    participant SocketIO
    participant SSHService
    participant SSHServer

    Client->>Express: HTTP Request
    Express->>Client: Send client files
    Client->>SocketIO: Establish Socket.IO connection
    alt HTTP Basic Auth used
        Note over SocketIO: Server has term from URL params
        SocketIO->>SSHService: Jump to "Connect with credentials"
    else No pre-existing credentials
        SocketIO->>Client: Emit "authentication" (request_auth)
        Client->>SocketIO: Emit "authenticate" (with credentials + optional term/cols/rows)
        Note over SocketIO: Server stores term from credentials
    end
    SocketIO->>SSHService: Connect with credentials
    SSHService->>SSHServer: Establish SSH connection
    alt Keyboard Interactive Auth
        SSHServer->>SSHService: Request additional auth
        SSHService->>SocketIO: Emit "authentication" (keyboard-interactive)
        SocketIO->>Client: Forward auth request
        Client->>SocketIO: Send auth response
        SocketIO->>SSHService: Forward auth response
        SSHService->>SSHServer: Complete authentication
    end
    SSHServer->>SSHService: Connection established
    SSHService->>SocketIO: Connection successful
    SocketIO->>Client: Emit "authentication" (success)
    SocketIO->>Client: Emit "getTerminal"
    Client->>SocketIO: Emit "terminal" (with dimensions only)
    SocketIO->>SSHService: Create shell with server-side term + client dimensions
    SSHService->>SSHServer: Create shell session
    SSHService->>SocketIO: Shell created
    SocketIO->>Client: Ready for input/output
    Note over Client,SSHServer: Bidirectional data flow established
```

The client works under the server's CSP with `script-src 'self'` (report-only
by default; see
[SECURITY.md](../../SECURITY.md#content-security-policy-is-report-only-by-default)):
it has no inline scripts, and terminal output is rendered as text by xterm.js, never as HTML.
After authentication the client can also send the `control` events `reauth`
and `replayCredentials` (see the [WebSocket API](../api/WEBSOCKET-API.md)).

## Development Flow

In development the client is served by the Vite dev server on port 3000,
which proxies `/ssh/socket.io` (WebSocket included) to the server on port
2222. The Socket.IO events are the same as above. See
[Development Setup](../development/SETUP.md).

```mermaid
sequenceDiagram
    participant Browser as Browser (:3000)
    participant Vite as Vite dev server (:3000)
    participant Server as WebSSH2 server (:2222)
    participant SSH as SSH server

    Browser->>Vite: GET client files (HMR enabled)
    Vite-->>Browser: Serve dev assets
    Browser->>Vite: Socket.IO (path: /ssh/socket.io)
    Vite->>Server: Proxy the WebSocket to http://localhost:2222
    Server-->>Browser: Emit "authentication" (request_auth)
    Browser->>Server: Emit "authenticate"
    Server->>SSH: Establish SSH connection
    SSH-->>Server: Connection established
    Server-->>Browser: Emit "authentication" (success), "getTerminal"
    Browser->>Server: Emit "terminal" (dimensions)
    Server->>SSH: Create shell session
    Note over Browser,SSH: Bidirectional data flow established
```
