// tests/support/host-rewriting-proxy.ts
// A minimal reverse proxy for tests that forwards HTTP requests and WebSocket
// upgrades to a gateway and rewrites Host (and sets X-Forwarded-Host) to a
// fixed value without the port, as `proxy_set_header Host $host;` does in
// examples/nginx/nginx.conf.

import { createServer, request as httpRequest, type Server, type IncomingHttpHeaders } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'

export interface HostRewritingProxy {
  readonly server: Server
  readonly port: number
  close(): Promise<void>
}

export interface HostRewritingProxyOptions {
  readonly listenHost: string
  /** Port to listen on; 0 picks a free one. */
  readonly listenPort: number
  readonly upstreamHost: string
  readonly upstreamPort: number
  /** Host header sent upstream, without a port. */
  readonly forwardedHost: string
}

function rewriteHeaders(headers: IncomingHttpHeaders, forwardedHost: string): IncomingHttpHeaders {
  return {
    ...headers,
    host: forwardedHost,
    'x-forwarded-host': forwardedHost,
    'x-forwarded-proto': 'http'
  }
}

function serializeUpgrade(method: string, url: string, headers: IncomingHttpHeaders): string {
  const lines = [`${method} ${url} HTTP/1.1`]
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue
    }
    for (const item of [value].flat()) {
      lines.push(`${name}: ${item}`)
    }
  }
  return `${lines.join('\r\n')}\r\n\r\n`
}

export async function startHostRewritingProxy(
  options: HostRewritingProxyOptions
): Promise<HostRewritingProxy> {
  const sockets = new Set<Socket>()
  const server = createServer((req, res) => {
    const upstream = httpRequest(
      {
        host: options.upstreamHost,
        port: options.upstreamPort,
        method: req.method,
        path: req.url,
        headers: rewriteHeaders(req.headers, options.forwardedHost)
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      }
    )
    upstream.on('error', () => {
      res.writeHead(502)
      res.end()
    })
    req.pipe(upstream)
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  server.on('upgrade', (req, clientSocket: Socket, head: Buffer) => {
    const upstream = connect(options.upstreamPort, options.upstreamHost, () => {
      upstream.write(
        serializeUpgrade(req.method ?? 'GET', req.url ?? '/', rewriteHeaders(req.headers, options.forwardedHost))
      )
      upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    sockets.add(upstream)
    upstream.on('close', () => sockets.delete(upstream))
    upstream.on('error', () => clientSocket.destroy())
    clientSocket.on('error', () => upstream.destroy())
  })

  await new Promise<void>((resolve) => {
    server.listen(options.listenPort, options.listenHost, () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo

  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) {
          socket.destroy()
        }
        server.close(() => {
          resolve()
        })
      })
  }
}
