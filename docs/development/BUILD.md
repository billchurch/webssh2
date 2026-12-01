# Build Process

`npm run build` builds the browser client and then the server:

```bash
npm run build          # both, client first
npm run build:client   # client only (Vite), into dist/public
npm run build:server   # server only (tsc), into dist/
```

The release artifact workflow is in the
[Build & Packaging Guide](../BUILD.md).

## Client artifacts

The client build (`client/client/src/vite.config.js`) writes to
`dist/public`, which is the only directory the server serves:

- `client.htm`: the page, built from `client/client/src/index.html`, with
  the empty `<script type="application/json" id="webssh2-config">` block the
  server fills at request time
- `webssh2-<hash>.js` and `webssh2-<hash>.css`: the application bundle and
  styles, plus any other hashed chunks and assets
- `favicon.ico`, under a fixed name

Every JS and CSS file starts with a banner:
`Version <client version> - <commit date> - <commit sha>`. The build takes
the sha and date from `GIT_SHA` and `GIT_COMMIT_DATE` in the environment,
then from `git`, and falls back to fixed values, so it builds without `.git`
(for example in the Docker build). It uses the commit date, not the build
time, so rebuilding the same commit with the same lockfile gives the same
output.

`npm run build:client` builds for production (minified, no source maps).
For an unminified development build with inline source maps, run
`npm run builddev --workspace client`; to inspect the bundle, run
`npm run analyze --workspace client`.

## Troubleshooting

### `npm ERR! Error: EPERM: operation not permitted`

This is a file permission problem: npm is trying to change files the current
user doesn't own, often in a dev container or after an install as root.

1. Make sure you own the working tree, for example
   `sudo chown -R "$(whoami)" node_modules`.
2. Run npm as the same user every time, not sometimes as root.
3. Clear the npm cache with `npm cache clean --force`.
4. Remove `node_modules` and reinstall with `npm ci`.
