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
WEBSSH2_LISTEN_IP=127.0.0.1 \
WEBSSH2_HTTP_ORIGINS=http://localhost:3000,http://127.0.0.1:3000 \
  npm run dev
```

This runs `index.ts` with `tsx watch` and `DEBUG=webssh2:*`:

- The server listens on port `2222`. Without `WEBSSH2_LISTEN_IP` it
  listens on `0.0.0.0`, every IPv4 interface, so anyone on your network
  can reach it directly, whatever the client dev server does. The setting
  above keeps it on loopback.
- `WEBSSH2_HTTP_ORIGINS` lists the client dev server's origins. The page
  the dev server serves carries no gateway page token, and the default
  `http.origins` (`*:*`) lists no origin, so without this the server
  refuses the dev page's Socket.IO connection (`connect_error: Forbidden`,
  logged as `socket_origin_rejected` with step `missing-token`). See
  [`WEBSSH2_HTTP_ORIGINS`](../configuration/ENVIRONMENT-VARIABLES.md).
  The dev page's client connects over WebSocket only, and that upgrade
  carries Origin. The dev config injects no `socket.transports`, and the
  client doesn't set Socket.IO's `tryAllTransports`, so a failed
  WebSocket ends the connection; it never falls back to long-polling. If
  it did, the polling GET on loopback would carry
  `Sec-Fetch-Site: same-origin` and no Origin, and the server would ask
  for a page token the dev page doesn't have.
- It restarts when server files change.

### Starting the Client

In your second terminal:

```bash
npm run dev --workspace client
```

This starts the Vite dev server on port `3000` with hot module replacement.
If port `3000` is taken it exits rather than moving to another port
(`server.strictPort`), since the origins above and the SSH tunnel below
assume `3000`.

- It listens on `127.0.0.1` only (IPv4 loopback, the same family as the
  server); open `http://localhost:3000`. A Vite dev server is not hardened
  for network exposure: with vulnerable Vite versions anyone who can reach
  it can run code on your machine
  ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)).
- It proxies `/ssh/socket.io` (WebSocket included) to `http://127.0.0.1:2222`
  (`server.proxy` in `client/client/src/vite.config.js`). Vite does not
  check the Host header of proxied WebSocket upgrades, so the proxy has its
  own guard (`client/client/src/dev-proxy-guard.mjs`). It refuses a Host
  that Vite would not accept, that isn't in canonical form, or that is an
  unspecified address (`0.0.0.0`, `::`), which stops DNS rebinding. It
  also refuses an Origin other than the dev server's own (scheme
  included), a WebSocket upgrade without Origin, and a request
  whose `Sec-Fetch-*` headers say another site sent it. Other sites open
  in your browser can't open a socket to the WebSSH2 server through it.
  Behind an HTTPS-terminating proxy the browser's https Origin never
  matches the dev server's own http one, so the guard refuses every
  request that carries Origin there, the dev page's own included. A blind
  GET with no Origin and no `Sec-Fetch-*` (from an older browser, or
  through a proxy that strips those headers) is still judged as a
  program's and passes, as it would without the proxy.
- It serves only the client sources (`client/client/src`), the
  repository's `node_modules` and Vite's dependency cache
  (`client/node_modules/.vite`); see `server.fs.allow`. `node_modules`
  also holds Vite's and Vitest's caches (`node_modules/.vite`,
  `.vite-temp`) and the workspace link `node_modules/@webssh2/client`,
  which points at the whole `client/` workspace. Vite follows symlinks,
  so don't link anything private into these directories. Inside them,
  `server.fs.deny` still refuses, in any letter case: `.env*`, `*.env`,
  `*.{crt,pem,key,p12,pfx,cer,der}`, `*.{ppk,jks,keystore,asc,gpg}`,
  `*.p8`, `id_*`, `.npmrc`, `.yarnrc.yml`, `.netrc`, `_netrc`,
  `.pgpass`, `.git-credentials`, `credentials`, `credentials.*`,
  `config.json` and `**/.git/**` (tested in
  `client/tests/dev-server-config.test.js`). Never set
  `server.allowedHosts: true`: it turns off Vite's Host check. The dev
  server refuses to start if `server.allowedHosts` holds an entry that
  would let any rebinding name in, such as one from Vite's own
  `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`.
- It fills the page's JSON config block with a development config, so the
  CSP-compatible config path is exercised:

```json
{
  "socket": { "url": "http://localhost:2222", "path": "/ssh/socket.io" },
  "ssh": { "port": 22 }
}
```

The client honours an injected `socket.url` only when its host and port
(`URL.host`) match the page's, or the host is listed in the injected
`socket.allowedHosts`. `localhost:2222` does not match `localhost:3000`,
so the client uses the same-origin socket, and the Vite proxy carries it
to the server.

#### Reaching the dev server from another device

Stay on loopback when you can. To use the dev server from another machine,
prefer an SSH tunnel from that machine, which keeps both servers on
loopback:

```bash
ssh -L 3000:127.0.0.1:3000 you@dev-machine   # then open http://localhost:3000 there
```

If you must listen on the network, opt in for that run only, on one
address of a network you trust, rather than on every interface:

```bash
npm run dev --workspace client -- --host 192.0.2.10   # one address
npm run dev --workspace client -- --host              # every interface: avoid
```

Add the page's origin (`http://192.0.2.10:3000`) to `WEBSSH2_HTTP_ORIGINS`
for the server. If you reach the dev server by a host name other than the
one given to `--host`, list that name in `WEBSSH2_DEV_ALLOWED_HOSTS`
(comma-separated exact host names; only the client dev server reads it),
for example `mybox,dev.example.lan`. Suffix entries (`.example.com`),
which Vite would match against every name below them, are refused: no
label count tells a registrable domain from a public suffix such as
`.co.uk`, `.github.io` or `.asso.eu.org`, under which anyone can register
a name. List each exact host name instead. `localhost` and `*.localhost`
names need no entry. Also refused: `.`, `*`, `true` (any case), a
trailing dot and a port. If Vite's resolved list holds any of these, from
`WEBSSH2_DEV_ALLOWED_HOSTS`, `--host` or Vite's own
`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`, the dev or preview server
refuses to start and names each entry with the reason. `vite build` is
not affected. The guard accepts only `localhost`, `*.localhost` names, IP
addresses and the exact names in Vite's resolved `allowedHosts`, which
already holds a `--host <name>`.

With `--host`, anyone who can reach that address can:

- read every file the dev server serves: the client's sources, the
  `client/` workspace (through its `node_modules` link), any package in
  `node_modules`, and the caches there;
- exploit any present or future Vite dev-server vulnerability, as in
  GHSA-p4f5-76q4-ffq7;
- use the `/ssh/socket.io` proxy to reach your local WebSSH2 server, even
  one bound to loopback. The guard stops other web pages, not other
  programs: a program sets any Host and Origin it likes. The server's own
  handshake check (`app/security/socket-origin.ts`) lets in a client that
  sends no Origin and no `Sec-Fetch-*` header, as programs do. The server
  then asks for SSH credentials as usual, but any default credentials in
  your `config.json` (`user.name`, `user.password`, `user.privateKey`)
  would be theirs too.

On a plain-http address, a foreign page in your browser is not fully kept
out either, although the dev page itself never uses long-polling.
Browsers send `Sec-Fetch-*` only to loopback and https destinations
(older browsers never do), and a no-cors GET (an `<img>`) carries no
Origin. Such a GET passes the guard and the server's check, which treat
it as a program, and can open Socket.IO long-polling sessions. It can't
read the responses, and Socket.IO's POSTs and WebSocket upgrades carry
Origin, so they are refused. On loopback the same GET carries
`Sec-Fetch-Site: cross-site` and is refused, except from older
browsers.

`npm run watch --workspace client` runs the same dev server and takes the
same flags.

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
