import { defineConfig } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import solid from 'vite-plugin-solid'
import tailwindcss from '@tailwindcss/vite'
import { resolveBuildInfo, runGit } from './build-info.mjs'
import {
  createDevProxyBypass,
  parseAllowedHosts,
  unsafeAllowedHosts
} from './dev-proxy-guard.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The server serves the client from its own dist/public (app/client-path.ts),
// so the client builds straight into the repository's dist/.
const outDir = path.resolve(__dirname, '../../../dist/public')

// The dev server may serve the client sources, the hoisted dependencies and
// Vite's pre-bundled dependency cache, nothing else. Vite's default is the
// workspace root, which here is the whole repository (config.json, .env*,
// keys), reachable by anyone who can reach the dev server.
const fsAllow = [
  __dirname,
  path.resolve(__dirname, '../../../node_modules'),
  path.resolve(__dirname, '../../node_modules/.vite')
]

// Never served, even inside fsAllow; Vite matches these ignoring case.
// Setting `fs.deny` replaces Vite's defaults (8.3.8: `.env`, `.env.*`,
// `*.{crt,pem,key,p12,pfx,cer,der}`, `.npmrc`, `.yarnrc.yml`,
// `**/.git/**`), so this list covers each of them: `.env*` covers the
// first two. Patterns without a slash match at any depth.
const fsDeny = [
  '.env*',
  '*.env',
  '*.{crt,pem,key,p12,pfx,cer,der}',
  '*.{ppk,jks,keystore,asc,gpg}',
  'id_*',
  '.npmrc',
  '.yarnrc.yml',
  '.netrc',
  '_netrc',
  '.pgpass',
  '.git-credentials',
  'credentials',
  'credentials.*',
  '*.p8',
  'config.json',
  '**/.git/**'
]

// Extra Host names the dev server answers to, besides localhost and IP
// addresses: WEBSSH2_DEV_ALLOWED_HOSTS, comma-separated exact names, so no
// one has to edit this file. A suffix entry (`.example.com`) or another
// unsafe entry stops the dev server at start-up, with the reason. Never
// set `server.allowedHosts: true`: it turns off
// Vite's Host check and lets any site that rebinds its DNS name to this
// machine read from the dev server.
const allowedHosts = parseAllowedHosts(process.env.WEBSSH2_DEV_ALLOWED_HOSTS)

// The /ssh/socket.io proxy guard reads Vite's resolved allowedHosts, which
// also holds the names Vite adds itself (`--host <name>`). The plugin hands
// them over once the config is resolved; until then the guard has none.
function resolvedAllowedHosts() {
  const resolved = { hosts: [] }
  return {
    plugin: {
      name: 'webssh2-allowed-hosts',
      configResolved(config) {
        // Only a running server (dev or preview, both `serve`) answers
        // Host headers; `vite build` must never stop on this.
        const unsafe =
          config.command === 'serve'
            ? unsafeAllowedHosts(config.server.allowedHosts)
            : []
        if (unsafe.length > 0) {
          throw new Error(
            [
              'Refusing to start: server.allowedHosts would let any site',
              'that rebinds its DNS name read the dev server',
              `(${unsafe.join('; ')}). Check --host,`,
              'WEBSSH2_DEV_ALLOWED_HOSTS and',
              '__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS.'
            ].join(' ')
          )
        }
        resolved.hosts = config.server.allowedHosts
      }
    },
    get: () => resolved.hosts
  }
}

// Load the client's package.json (resolved from this file, not the cwd)
const packageJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8')
)

// Commit sha and date: GIT_SHA / GIT_COMMIT_DATE from the environment, else
// git, else fixed defaults (the Docker build has no .git). Commit date, not
// build time, keeps the build reproducible. See build-info.mjs.
const { commitHash, commitDate } = resolveBuildInfo({
  git: (args) => runGit(args, __dirname)
})

// Generate banner string
const bannerString = `Version ${packageJson.version} - ${commitDate} - ${commitHash}`

// Custom plugin to inject banner into files
function bannerPlugin() {
  return {
    name: 'banner-plugin',
    generateBundle(options, bundle) {
      const banner = `/* ${bannerString} */\n`

      for (const fileName in bundle) {
        const chunk = bundle[fileName]

        if (chunk.type === 'chunk' && fileName.endsWith('.js')) {
          chunk.code = banner + chunk.code
        } else if (chunk.type === 'asset' && fileName.endsWith('.css')) {
          chunk.source = banner + chunk.source
        }
      }
    }
  }
}

// Plugin to copy favicon and fix HTML output
function copyAssetsPlugin() {
  return {
    name: 'copy-assets',
    writeBundle() {
      // Copy favicon
      const faviconSource = path.resolve(__dirname, './favicon.ico')
      const faviconDest = path.join(outDir, 'favicon.ico')

      if (fs.existsSync(faviconSource)) {
        fs.copyFileSync(faviconSource, faviconDest)
      }

      // Rename index.html to client.htm
      const sourceHtml = path.join(outDir, 'index.html')
      const destHtml = path.join(outDir, 'client.htm')

      if (fs.existsSync(sourceHtml)) {
        fs.renameSync(sourceHtml, destHtml)
      }
    }
  }
}

// Custom plugin to handle HTML template processing
function htmlTemplatePlugin() {
  return {
    name: 'html-template-plugin',
    transformIndexHtml(html, { mode }) {
      const isDevelopment = mode === 'development'

      // Replace template variables
      html = html.replace(
        '<!-- Version <%= htmlWebpackPlugin.options.version %> -->',
        `<!-- Version ${bannerString} -->`
      )

      // In development, inject dev config into the JSON data block so the
      // CSP-compatible read path is exercised. In production the block keeps
      // its `null` placeholder for the gateway to replace.
      if (isDevelopment) {
        const webssh2Config = JSON.stringify({
          socket: { url: 'http://localhost:2222', path: '/ssh/socket.io' },
          ssh: { port: 22 }
        })

        html = html.replace(
          '<script type="application/json" id="webssh2-config">null</script>',
          `<script type="application/json" id="webssh2-config">${webssh2Config}</script>`
        )
      }

      return html
    }
  }
}

export default defineConfig(({ mode }) => {
  const isDevelopment = mode === 'development'
  const devHosts = resolvedAllowedHosts()

  return {
    root: path.resolve(__dirname, './'),
    base: './',

    define: {
      BANNER_STRING: JSON.stringify(bannerString)
    },

    plugins: [
      tailwindcss(),
      solid(),
      bannerPlugin(),
      htmlTemplatePlugin(),
      copyAssetsPlugin(),
      devHosts.plugin
    ],

    build: {
      outDir,
      emptyOutDir: true,

      // Vite 8: Rolldown replaces Rollup
      rolldownOptions: {
        input: {
          main: 'index.html'
        },
        output: {
          hashCharacters: 'hex',
          entryFileNames: (chunkInfo) => {
            return chunkInfo.name === 'main'
              ? 'webssh2-[hash].js'
              : '[name]-[hash].js'
          },
          chunkFileNames: '[name]-[hash].js',
          assetFileNames: (assetInfo) => {
            // Rolldown follows Rollup's `names` array API; keep `name`
            // as fallback for compatibility. favicon.ico keeps a stable
            // name (server contract; see #109).
            const assetName =
              assetInfo.names?.[0] ?? assetInfo.name ?? ''
            if (assetName === 'favicon.ico') {
              return 'favicon.ico'
            }
            if (assetName === 'style.css' || assetName === 'index.css') {
              return 'webssh2-[hash].css'
            }
            if (assetName.startsWith('main') && assetName.endsWith('.css')) {
              return 'webssh2-[hash].css'
            }
            return '[name]-[hash][extname]'
          }
        }
      },

      // Vite 8 default minifier (Oxc) in prod, off in dev.
      // NOTE: Oxc performs dead-code/unused elimination (the old
      // terserOptions disabled it). Gate on the functional smoke test;
      // `minify: 'terser'` is the escape hatch if behavior is lost (requires
      // reinstalling terser as devDependency; Vite 8 optional-peers it).
      minify: !isDevelopment,

      cssMinify: !isDevelopment,

      chunkSizeWarningLimit: 500,

      sourcemap: isDevelopment ? 'inline' : false
    },

    server: {
      port: 3000,
      // The docs, the dev origin in WEBSSH2_HTTP_ORIGINS and the SSH tunnel
      // all assume 3000: fail rather than move to another port.
      strictPort: true,
      open: false,
      // Loopback only. A dev server reachable from the network lets anyone
      // there read the files below and, with vulnerable Vite versions, run
      // code (GHSA-p4f5-76q4-ffq7). `127.0.0.1`, not `localhost`: Node binds
      // `localhost` to whichever address resolves first (::1 on macOS), so
      // the family would vary by machine and `ssh -L 3000:127.0.0.1:3000`
      // could miss it. Browsers still reach it at http://localhost:3000.
      // For LAN access, use an SSH tunnel, or opt in per run:
      //   npm run dev --workspace client -- --host <address>
      // See docs/development/SETUP.md.
      host: '127.0.0.1',
      allowedHosts,
      fs: {
        strict: true,
        allow: fsAllow,
        deny: fsDeny
      },
      proxy: {
        '/ssh/socket.io': {
          // 127.0.0.1, not localhost: the server listens on IPv4 (0.0.0.0
          // by default, 127.0.0.1 with WEBSSH2_LISTEN_IP=127.0.0.1), and
          // localhost may resolve to ::1 first.
          target: 'http://127.0.0.1:2222',
          ws: true,
          changeOrigin: true,
          // Vite skips its Host check for proxied WebSocket upgrades; this
          // refuses other sites' requests (dev-proxy-guard.mjs).
          bypass: createDevProxyBypass(devHosts.get)
        }
      }
    },

    publicDir: false,

    resolve: {
      alias: {
        '@': path.resolve(__dirname, './')
      }
    },

    optimizeDeps: {
      include: ['debug', '@xterm/xterm', '@xterm/addon-fit', 'socket.io-client']
    }
  }
})
