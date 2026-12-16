# WebSSH2 client (`client/` workspace)

The browser client for WebSSH2: SolidJS, Vite, Tailwind CSS and xterm.js.
It is a private npm workspace (`@webssh2/client`) and is not published.

It was imported as a snapshot of
[billchurch/webssh2_client@f17d468](https://github.com/billchurch/webssh2_client/commit/f17d4686e417068ca22df091675c138b8241dc22)
([#615](https://github.com/billchurch/webssh2/issues/615)); that repository is now archived and read-only, and keeps
the client's earlier history.
The server has served this build since [#624](https://github.com/billchurch/webssh2/pull/624).
The client's docs are in [`docs/`](../docs/README.md), starting with
[Client Architecture](../docs/architecture/CLIENT.md).

From the repo root (`npm ci` installs both packages):

```bash
npm run lint:client       # ESLint and html-validate
npm run typecheck:client
npm run test:client       # node --test
npm run build:client      # Vite bundle in dist/public
node client/scripts/audit-gate.mjs
```

`npm run dev --workspace client` (or `npm run watch --workspace client`)
starts the Vite dev server on `127.0.0.1:3000` only; open
`http://localhost:3000`. Run the WebSSH2 server beside it with
`WEBSSH2_LISTEN_IP=127.0.0.1` (it listens on every interface otherwise)
and `WEBSSH2_HTTP_ORIGINS=http://localhost:3000,http://127.0.0.1:3000`
(without it the server refuses the dev page's socket); see
[Development Setup](../docs/development/SETUP.md#starting-the-server).

To use the dev server from another machine, prefer an SSH tunnel
(`ssh -L 3000:127.0.0.1:3000 you@dev-machine`), which keeps it on
loopback. If you must listen on the network, opt in for that run on one
address of a network you trust:
`npm run dev --workspace client -- --host 192.0.2.10`, and add that
origin to `WEBSSH2_HTTP_ORIGINS`. To reach it by another host name, list
the exact name in `WEBSSH2_DEV_ALLOWED_HOSTS` (read by the dev server
only; suffix entries such as `.example.com` stop it from starting).
`--host` exposes three things to anyone who can reach that address: the
files the dev server serves (the client workspace, `node_modules` and the
caches there), any Vite dev-server vulnerability, and the
`/ssh/socket.io` proxy to your local WebSSH2 server. The proxy's guard
is no defence against other programs, and only a partial one against
other web pages: on a plain-http address their no-cors GETs still reach
the server's long-polling, though they can't read the replies. See
[Reaching the dev server from another device](../docs/development/SETUP.md#reaching-the-dev-server-from-another-device).

The build stamps the bundle with the commit sha and date. It reads
`GIT_SHA` and `GIT_COMMIT_DATE` from the environment, then asks `git`, and
falls back to fixed values, so it builds without `.git`.
