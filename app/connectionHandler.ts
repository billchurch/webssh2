import type { Request, Response } from 'express'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createNamespacedDebug } from './logger.js'
import { HTTP, MESSAGES, DEFAULTS, TELNET_DEFAULTS } from './constants/index.js'
import { SOCKET_AUTH_STORED_LOGIN } from './constants/socket-events.js'
import {
  transformAssetPaths,
  transformHtml,
  injectConfigWithThemingString,
} from './utils/html-transformer.js'
import { getCachedThemingJson } from './services/theming/index.js'
import type { AuthSession, HeaderOverride } from './auth/auth-utils.js'
import type { Config, ThemingConfig } from './types/config.js'
import { getConfig } from './config.js'
import { getClientPublicPath } from './client-path.js'
import { isWellFormedSocketToken, issueSocketToken } from './security/socket-token.js'
import { resolveAuth } from './auth/auth-session.js'
import { readAuthState } from './auth/auth-session-adapter.js'

const debug = createNamespacedDebug('connectionHandler')

type Sess = AuthSession

/**
 * Module-level reference to the resolved theming config. Set once at startup
 * via `setHandlerThemingConfig` so per-request handling does not need to
 * re-resolve config. When `null` or when `enabled === false`, the legacy
 * non-theming injection path is used (zero behavior change).
 */
let loadedTheming: ThemingConfig | null = null

/**
 * Wire the resolved server theming config into the connection handler.
 * Called once at startup from the app bootstrap.
 */
export function setHandlerThemingConfig(cfg: ThemingConfig | undefined): void {
  loadedTheming = cfg ?? null
}

/**
 * Test-only helper to clear the wired theming config so each test starts
 * from the legacy (no-theming) code path.
 */
export function resetHandlerThemingConfigForTests(): void {
  loadedTheming = null
}

function buildSocketConfig(
  req: Request,
  isTelnet: boolean,
  cfg: Config,
  socketToken: string | undefined,
  declineStoredLogin = false,
): Record<string, unknown> {
  const socketPath = isTelnet ? TELNET_DEFAULTS.IO_PATH : DEFAULTS.IO_PATH
  const socketFragment: Record<string, unknown> = {
    url: `${req.protocol}://${req.get('host')}`,
    path: socketPath,
  }
  if (socketToken !== undefined) {
    // Sent back in the Socket.IO auth payload (app/security/socket-token.ts)
    socketFragment['token'] = socketToken
  }
  if (declineStoredLogin) {
    // Sent back in the auth payload too: the socket then asks for credentials
    Object.assign(socketFragment, { [SOCKET_AUTH_STORED_LOGIN]: false })
  }
  const transport = cfg.options.transport
  if (Array.isArray(transport) && transport.length > 0) {
    socketFragment['transports'] = transport
  }
  const result: Record<string, unknown> = {
    socket: socketFragment,
    autoConnect: req.path.startsWith('/host/'),
  }
  if (isTelnet) {
    result['protocol'] = 'telnet'
  }
  return result
}

function buildConnectionMode(opts: ConnectionOptions | undefined): Record<string, unknown> {
  if (opts?.connectionMode === undefined) {
    return {}
  }
  const result: Record<string, unknown> = {
    connectionMode: opts.connectionMode,
  }
  if (opts.lockedHost !== undefined) {
    result['lockedHost'] = opts.lockedHost
  }
  if (opts.lockedPort !== undefined) {
    result['lockedPort'] = opts.lockedPort
  }
  debug('Connection mode set:', {
    mode: opts.connectionMode,
    lockedHost: opts.lockedHost,
    lockedPort: opts.lockedPort,
  })
  return result
}

/**
 * Build the default ssh.sshterm fragment so manual page loads pick up
 * config.ssh.term (billchurch/webssh2#572). Only the terminal type is
 * injected — never host/port/credentials. Telnet TERM is governed by
 * config.telnet.term server-side, so telnet routes get nothing here.
 */
function buildTermConfig(cfg: Config, isTelnet: boolean): Record<string, unknown> {
  if (isTelnet || cfg.ssh.term === '') {
    return {}
  }
  return { ssh: { sshterm: cfg.ssh.term } }
}

/**
 * The stored login the page connects with on load, as the socket will
 * resolve it (app/auth/auth-session.ts). Only its target reaches the page;
 * the credentials stay in the session.
 */
function buildSshCredentials(
  session: Sess | undefined,
  req: Request & { sessionID?: string },
  cfg: Config,
): Record<string, unknown> {
  const resolution = resolveAuth(readAuthState(session, cfg), cfg)
  if (resolution.method === 'manual') {
    return {}
  }
  const { target } = resolution.login
  const sshFragment: Record<string, unknown> = {
    host: target.host,
    port: target.port,
  }
  // Session term > config.ssh.term > nothing (#572); the stored term is
  // config.ssh.term when the login was stored without one
  if (target.term !== '') {
    sshFragment['sshterm'] = target.term
  }
  debug('Session-only auth enabled - credentials remain server-side: %O', {
    authType: resolution.method === 'basicAuth' ? 'Basic Auth' : 'POST',
    host: target.host,
    port: target.port,
    term: target.term,
    sessionId: req.sessionID,
    hasCredentials: true,
  })
  return {
    ssh: sshFragment,
    autoConnect: true,
  }
}

/**
 * Build the header fragment for tempConfig.
 *
 * Returns an empty object (no header slice) when nothing is configured —
 * the client falls back to its own default rendering (no bar shown).
 * Otherwise returns { header: {...} } with text and background populated
 * based on field-wise override precedence: this request's override > cfg.header.
 */
function buildHeaderConfig(
  cfg: Config,
  headerOverride: HeaderOverride | undefined,
): Record<string, unknown> {
  const overrideText = headerOverride?.text
  const overrideBackground = headerOverride?.background

  const text = overrideText ?? cfg.header.text
  const background = overrideBackground ?? cfg.header.background

  if (text == null && background == null) {
    return {}
  }

  const header: Record<string, unknown> = {}
  if (text != null) {
    header['text'] = text
  }
  if (background != null) {
    header['background'] = background
  }
  return { header }
}

function buildTerminalConfig(cfg: Config): Record<string, unknown> {
  // Only injected when enabled — keeps the config payload byte-identical
  // for deployments that have not opted in (billchurch/webssh2#497).
  if (cfg.options.terminal?.shiftEnterNewline !== true) {
    return {}
  }
  return { terminal: { shiftEnterNewline: true } }
}

function buildConnectionInfoConfig(cfg: Config): Record<string, unknown> {
  // Left out entirely while off (ADR 0002, #679)
  return cfg.options.connectionInfo === true ? { connectionInfo: true } : {}
}

async function sendClient(
  config: Record<string, unknown>,
  res: Response,
  basePath?: string,
): Promise<void> {
  try {
    const data = await readClientTemplate()
    debug('Transforming HTML with config')
    // The generated HTML embeds per-request config; never cache it.
    res.setHeader('Cache-Control', 'no-store')
    const themingCfg = loadedTheming
    if (themingCfg !== null && themingCfg.enabled === true) {
      const htmlWithAssetPaths = transformAssetPaths(data, basePath)
      const themingJson = getCachedThemingJson(themingCfg)
      const modifiedHtml = injectConfigWithThemingString(htmlWithAssetPaths, config, themingJson)
      res.send(modifiedHtml)
      return
    }
    const modifiedHtml = transformHtml(data, config, basePath)
    res.send(modifiedHtml)
  } catch {
    res.status(HTTP.INTERNAL_SERVER_ERROR).send(MESSAGES.CLIENT_FILE_ERROR)
  }
}

let cachedClientTemplate: string | null = null

async function readClientTemplate(): Promise<string> {
  if (cachedClientTemplate != null) {
    return cachedClientTemplate
  }

  const clientTemplatePath = join(getClientPublicPath(), DEFAULTS.CLIENT_FILE)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- path is beneath the resolved client package public directory
  cachedClientTemplate = await fs.readFile(clientTemplatePath, 'utf8')
  return cachedClientTemplate
}

interface ConnectionOptions {
  host?: string
  /** Connection mode: 'full' allows editing host/port, 'host-locked' restricts to credentials only */
  connectionMode?: 'full' | 'host-locked'
  /** Host that cannot be changed (when connectionMode is 'host-locked') */
  lockedHost?: string
  /** Port that cannot be changed (when connectionMode is 'host-locked') */
  lockedPort?: number
  /** Protocol type: 'ssh' (default) or 'telnet' */
  protocol?: 'ssh' | 'telnet'
  /**
   * false opens the login form instead of connecting on load, for a
   * /host/ page whose Basic Auth credentials were not kept
   */
  autoConnect?: false
  /**
   * Header text and background from this request's URL or form; applies to
   * this page only and is never stored in the session (ADR 0007)
   */
  headerOverride?: HeaderOverride | undefined
  /**
   * true: the page neither shows the session's stored login nor connects
   * with it; its socket asks the server not to use it (#721)
   */
  declineStoredLogin?: true
}

export function buildTempConfig(
  req: Request & { session?: Sess; sessionID?: string },
  cfg: Config,
  opts?: ConnectionOptions,
  socketToken?: string,
): Partial<Config> {
  const isTelnet = opts?.protocol === 'telnet'
  const declineStoredLogin = opts?.declineStoredLogin === true
  const tempConfig: Record<string, unknown> = buildSocketConfig(
    req as Request,
    isTelnet,
    cfg,
    socketToken,
    declineStoredLogin,
  )
  if (opts?.autoConnect === false) {
    tempConfig['autoConnect'] = false
  }
  Object.assign(tempConfig, buildConnectionMode(opts))
  // Default term first; a session-supplied ssh fragment overwrites it wholesale.
  Object.assign(tempConfig, buildTermConfig(cfg, isTelnet))
  // Session credentials are SSH-only: a telnet page never auto-connects
  // with them, nor takes the stored SSH target
  if (!isTelnet && !declineStoredLogin) {
    Object.assign(tempConfig, buildSshCredentials(req.session, req, cfg))
  }
  Object.assign(tempConfig, buildHeaderConfig(cfg, opts?.headerOverride))
  Object.assign(tempConfig, buildTerminalConfig(cfg))
  if (!isTelnet) {
    Object.assign(tempConfig, buildConnectionInfoConfig(cfg))
  }
  return tempConfig
}

/**
 * The Socket.IO handshake token for this page (app/security/socket-token.ts).
 *
 * A session that holds data (credentials, options) is saved anyway, so its
 * token is stored in it, created once and reused so every tab of the
 * session keeps working. An empty session is left untouched, so an
 * anonymous page view allocates no session and sets no cookie; its page
 * gets a fresh signed token that opens only a socket with an empty session.
 */
function pageSocketToken(session: Sess, cfg: Config): string {
  const hasData = Object.keys(session).some((key) => key !== 'cookie')
  const existing = session.socketToken
  if (hasData && isWellFormedSocketToken(existing)) {
    return existing
  }
  const token = issueSocketToken(cfg.session.secret, Date.now())
  if (hasData) {
    session.socketToken = token
  }
  return token
}

export default async function handleConnection(
  req: Request & { session?: Sess; sessionID?: string },
  res: Response,
  opts?: ConnectionOptions,
): Promise<void> {
  debug('Handling connection req.path:', (req as Request).path)

  const cfg = await getConfig()
  const socketToken = pageSocketToken(req.session, cfg)
  const tempConfig = buildTempConfig(req, cfg, opts, socketToken)

  const isTelnet = opts?.protocol === 'telnet'
  const basePath = isTelnet ? '/telnet/assets/' : undefined

  await sendClient(tempConfig, res, basePath)
}
