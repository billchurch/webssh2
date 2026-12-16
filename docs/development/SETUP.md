# WebSSH2 Development Guide

This guide explains how to run the WebSSH2 server and its browser client for
development. Both live in this repository: the server at the root and the
client in the `client/` npm workspace (see
[Client Architecture](../architecture/CLIENT.md)).

## Prerequisites

- Node.js 22.23.4 or later 22.x, 24.22.1 or later 24.x, or 26.12.1 or later
  (the `engines` field in `package.json`)
- npm
- Git
- Two terminal windows/sessions

## Project Setup

Clone the repository and install both packages. `npm ci` at the root installs
the server and the `client/` workspace from the one lockfile:

```bash
git clone https://github.com/billchurch/webssh2.git
cd webssh2
npm ci
```

## Development Workflow

### Starting the Server

In your first terminal:

```bash
npm run dev
```

This runs `index.ts` with `tsx watch` and `DEBUG=webssh2:*`:

- The server listens on port `2222`
- It restarts when server files change

### Starting the Client

In your second terminal:

```bash
npm run dev --workspace client
```

This starts the Vite dev server on port `3000` with hot module replacement:

- It listens on `localhost` only. A Vite dev server is not hardened for
  network exposure: anyone who can reach it can read files on your machine
  and, with vulnerable Vite versions, run code
  ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)).
  To reach it from another device on a network you trust, opt in for that
  run with `npm run dev --workspace client -- --host` (all interfaces) or
  `-- --host <address>`.
- It proxies `/ssh/socket.io` (WebSocket included) to `http://localhost:2222`
  (`server.proxy` in `client/client/src/vite.config.js`)
- It fills the page's JSON config block with a development config, so the
  CSP-compatible config path is exercised:

```json
{
  "socket": { "url": "http://localhost:2222", "path": "/ssh/socket.io" },
  "ssh": { "port": 22 }
}
```

The client honours an injected `socket.url` only when its host matches the
page's host or is listed in the injected `socket.allowedHosts`, so on `localhost:3000` it uses the same-origin socket and the
Vite proxy carries it to the server.

### Accessing the Development Environment

Open `http://localhost:3000` in your browser. To test against the built
client served by the server itself instead, run `npm run build` and open
`http://localhost:2222/ssh`.

## Development Architecture

```mermaid
sequenceDiagram
    participant Browser as Browser<br/>(localhost:3000)
    participant Vite as Vite dev server<br/>(Port 3000)
    participant Server as WebSSH2 Server<br/>(Port 2222)
    participant SSH as SSH Server<br/>(Port 22)

    Note over Browser,SSH: Development Data Flow

    Browser->>+Vite: HTTP Request
    Vite->>-Browser: Serve Client Files (HMR)

    Browser->>+Vite: WebSocket Connection
    Vite->>+Server: Proxy /ssh/socket.io
    Server->>+SSH: SSH Connection

    Note over Browser,SSH: Bidirectional Communication

    SSH-->>-Server: SSH Data
    Server-->>-Vite: Socket.IO Events
    Vite-->>-Browser: WebSocket Events
```

The full event sequence is in [System Flows](../architecture/FLOWS.md).

## Checks

Run these from the repository root before a pull request. Each root script
covers both the server and the client:

```bash
npm run lint        # ESLint for the server, ESLint and html-validate for the client
npm run typecheck   # server and client
npm test            # build, Vitest, then the client's node --test suites
npm run test:e2e    # Playwright with an SSH container, for browser-flow changes
```

The client-only scripts are `npm run lint:client`, `npm run typecheck:client`,
`npm run test:client` and `npm run build:client`. The client's dependency
audit gate is `node client/scripts/audit-gate.mjs`.

The client's ESLint config bans unsanitized DOM sinks (`innerHTML` and
friends) and string-based timers. For UI changes, also run the manual
[accessibility checklist](./ACCESSIBILITY.md#manual-checklist).

## Important Notes

1. The client dev server (3000) and the WebSSH2 server (2222) must run at the
   same time.
2. Both use Socket.IO 4 (`socket.io` in the server, `socket.io-client` in the
   client), installed from the same lockfile.
3. The page has no inline scripts; CSP stays strict for scripts and allows
   inline styles for xterm.js.
4. Session data uses the in-process `createEphemeralSessionStore`, which
   intentionally keeps sessions ephemeral. This matches SSH lifecycle
   expectations, but replace it with a durable store if you ever need
   persistence across restarts.

### Session storage behaviour

The server wraps `express-session` with `createEphemeralSessionStore`, which mirrors the default memory store without triggering the production warning. Because SSH connections are short-lived and the process itself is treated as disposable, this design is intentional: session state is lost when the process exits. If you deploy in an environment where processes recycle frequently and you need resumable sessions, swap the store implementation for a durable backend (for example Redis) and configure it via the session middleware.

## Troubleshooting

If you encounter issues:

1. Ensure both dev servers are running (`npm run dev` and
   `npm run dev --workspace client`)
2. Check the browser console for client-side errors; turn on client debug
   logging with `localStorage.setItem('debug', 'webssh2-client:*')`
3. Check terminal output for server-side errors
4. Verify the ports (3000 and 2222) are available
5. Clear the browser cache if changes aren't showing

## Building for Production

```bash
npm run build
```

This builds the client into `dist/public` and then compiles the server into
`dist/`. See [Build Process](./BUILD.md) for the client artifacts.
