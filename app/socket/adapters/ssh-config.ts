import type { TerminalSettings } from '../../types/contracts/v1/socket.js'
import type { SshLogin } from '../../validation/ssh-target.js'
import type { Config } from '../../types/config.js'
import { createConnectionId, type SessionId } from '../../types/branded.js'
import type { Services, KeyboardInteractiveHandler } from '../../services/interfaces.js'
import { TERMINAL_DEFAULTS } from '../../constants/terminal.js'
import type { AdapterContext } from './service-socket-shared.js'
import { createNamespacedDebug } from '../../logger.js'
import { filterEnvironmentVariables } from '../../validation/environment.js'

const debug = createNamespacedDebug('ssh-config')

/**
 * Options for keyboard-interactive authentication handling
 */
export interface KeyboardInteractiveOptions {
  /** Handler callback for forwarding prompts to the client */
  onKeyboardInteractive?: KeyboardInteractiveHandler
  /** When true, all prompts are forwarded (bypasses auto-password for first round) */
  forwardAllPrompts?: boolean
}

export function buildSSHConfig(
  login: SshLogin,
  sessionId: SessionId,
  config: Config,
  keyboardInteractiveOptions?: KeyboardInteractiveOptions
): Parameters<Services['ssh']['connect']>[0] {
  const algorithms: Record<string, string[]> = {
    cipher: config.ssh.algorithms.cipher,
    compress: config.ssh.algorithms.compress,
    hmac: config.ssh.algorithms.hmac,
    kex: config.ssh.algorithms.kex,
    serverHostKey: config.ssh.algorithms.serverHostKey
  }

  // Log algorithms being used for this SSH connection
  debug('SSH connection config built', {
    sessionId,
    host: login.target.host,
    port: login.target.port,
    algorithms: {
      kex: algorithms['kex'],
      hmac: algorithms['hmac'],
      cipher: algorithms['cipher'],
      serverHostKey: algorithms['serverHostKey']
    }
  })

  // Parsed credentials hold only non-empty secrets, so they pass through as they are
  const { username, password, privateKey, passphrase } = login.credentials
  const forwardAllPrompts = keyboardInteractiveOptions?.forwardAllPrompts === true

  const result: Parameters<Services['ssh']['connect']>[0] = {
    sessionId,
    host: login.target.host,
    port: login.target.port,
    username,
    readyTimeout: config.ssh.readyTimeout,
    keepaliveInterval: config.ssh.keepaliveInterval,
    algorithms,
    ...(password === undefined ? {} : { password }),
    ...(privateKey === undefined ? {} : { privateKey }),
    ...(passphrase === undefined ? {} : { passphrase })
  }

  // Add keyboard-interactive options if handler provided
  if (keyboardInteractiveOptions?.onKeyboardInteractive !== undefined) {
    result.onKeyboardInteractive = keyboardInteractiveOptions.onKeyboardInteractive
  }

  if (forwardAllPrompts) {
    result.forwardAllPrompts = true
  }

  return result
}

/**
 * Apply the operator's ssh.envAllowlist to the session's env vars.
 * Unset allowlist keeps every var; an empty list keeps none.
 * Dropped key names (never values) are logged.
 */
function applyEnvAllowlist(
  envVars: Record<string, string>,
  allowlist: string[] | undefined
): Record<string, string> {
  if (allowlist === undefined) {
    return envVars
  }

  const filtered = filterEnvironmentVariables(envVars, allowlist)
  const dropped = Object.keys(envVars).filter((key) => !Object.hasOwn(filtered, key))
  if (dropped.length > 0) {
    debug('Dropped env vars filtered by ssh.envAllowlist', { keys: dropped })
  }

  return filtered
}

export function buildTerminalDefaults(
  settings: TerminalSettings | undefined,
  context: AdapterContext
): {
  term: string
  rows: number
  cols: number
  env: Record<string, string>
} {
  const req = context.socket.request as { session?: { envVars?: Record<string, string> } }
  // A page that declined the session's stored login takes none of its env (#721)
  const sessionEnv = context.authPipeline.usesSessionEnv() ? req.session?.envVars : undefined
  const envVars = applyEnvAllowlist(sessionEnv ?? {}, context.config.ssh.envAllowlist)
  const { initialTermSettings } = context.state
  // Operator default (config.ssh.term) sits between session settings and the
  // hard constant so clients that omit `term` still honour it (#572).
  const configTerm = context.config.ssh.term === '' ? undefined : context.config.ssh.term

  return {
    term: settings?.term ?? initialTermSettings.term ?? configTerm ?? TERMINAL_DEFAULTS.DEFAULT_TERM,
    rows: settings?.rows ?? initialTermSettings.rows ?? TERMINAL_DEFAULTS.DEFAULT_ROWS,
    cols: settings?.cols ?? initialTermSettings.cols ?? TERMINAL_DEFAULTS.DEFAULT_COLS,
    env: envVars
  }
}

export function createConnectionIdentifier(context: AdapterContext): ReturnType<typeof createConnectionId> | null {
  if (context.state.connectionId === null) {
    return null
  }

  return createConnectionId(context.state.connectionId)
}
