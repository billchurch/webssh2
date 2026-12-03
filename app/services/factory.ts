/**
 * Service factory for creating and wiring up all services
 */

import type { Config } from '../types/config.js'
import type {
  Services,
  ServiceDependencies,
  Logger,
  TelnetProtocolService
} from './interfaces.js'
import { AuthServiceImpl } from './auth/auth-service.js'
import { SSHServiceImpl } from './ssh/ssh-service.js'
import { TerminalServiceImpl } from './terminal/terminal-service.js'
import { SessionServiceImpl } from './session/session-service.js'
import { createSftpService, type SftpServiceDependencies } from './sftp/sftp-service.js'
import { createShellFileService } from './sftp/shell-file-service.js'
import { SessionStore } from '../state/store.js'
import debug from 'debug'
import { createAppStructuredLogger } from '../logger.js'
import type { StructuredLogger, StructuredLoggerOptions } from '../logging/structured-logger.js'
import { DEFAULT_SFTP_CONFIG } from '../config/default-config.js'
import { HostKeyService } from './host-key/host-key-service.js'
import { resolveHostKeyMode } from '../config/config-processor.js'
import { TelnetServiceImpl } from './telnet/telnet-service.js'

const factoryLogger = debug('webssh2:services:factory')

/**
 * Default logger implementation
 */
export class DefaultLogger implements Logger {
  private readonly debugLogger: debug.Debugger

  constructor(namespace: string = 'webssh2') {
    this.debugLogger = debug(namespace)
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    if (meta === undefined) {
      this.debugLogger(message)
    } else {
      this.debugLogger(message, meta)
    }
  }

  info(message: string, meta?: Record<string, unknown>): void {
    if (meta === undefined) {
      this.debugLogger('[INFO]', message)
    } else {
      this.debugLogger('[INFO]', message, meta)
    }
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    if (meta === undefined) {
      this.debugLogger('[WARN]', message)
    } else {
      this.debugLogger('[WARN]', message, meta)
    }
  }

  error(message: string, error?: Error, meta?: Record<string, unknown>): void {
    if (error === undefined && meta === undefined) {
      this.debugLogger('[ERROR]', message)
    } else if (error === undefined) {
      this.debugLogger('[ERROR]', message, meta)
    } else if (meta === undefined) {
      this.debugLogger('[ERROR]', message, error.message, error.stack)
    } else {
      this.debugLogger('[ERROR]', message, error.message, error.stack, meta)
    }
  }
}

/**
 * Extended service dependencies including store
 */
interface ExtendedServiceDependencies extends ServiceDependencies {
  store: SessionStore
}

/**
 * Optional overrides for createServices; anything left out is built from config
 */
export interface CreateServicesOverrides {
  logger?: Logger
  store?: SessionStore
}

/**
 * What createServices returns: the services, the session store they share,
 * and dispose(). dispose() clears the store's sessions, listeners and action
 * history. The old container's reset only dropped its own registrations;
 * nothing in production calls either.
 */
export interface ServicesHandle {
  services: Services
  store: SessionStore
  dispose(): void
}

/**
 * Build the logger, session store and every service once, wired together
 */
export function createServices(
  config: Config,
  deps: CreateServicesOverrides = {}
): ServicesHandle {
  const store = deps.store ?? createSessionStore(config)
  const services = buildServices({
    config,
    logger: deps.logger ?? createLogger(config),
    store,
    createStructuredLogger: (options) => createServiceStructuredLogger(config, options)
  })
  return {
    services,
    store,
    dispose: (): void => {
      factoryLogger('Disposing services')
      store.clear()
    }
  }
}

/**
 * Create all services from one set of dependencies
 */
function buildServices(
  deps: ExtendedServiceDependencies
): Services {
  factoryLogger('Creating services')

  // Create host key service if configured (needed by SSH service)
  const hostKeyConfig = resolveHostKeyMode(deps.config.ssh.hostKeyVerification)
  const hostKey = hostKeyConfig.enabled ? new HostKeyService(hostKeyConfig) : undefined

  // Create service implementations
  const auth = new AuthServiceImpl(deps, deps.store)
  const ssh = new SSHServiceImpl(deps, deps.store, hostKey)
  const terminal = new TerminalServiceImpl(deps, deps.store)
  const session = new SessionServiceImpl(deps, deps.store)

  // Create file service (SFTP or shell backend) if configured
  const sftpConfig = deps.config.ssh.sftp ?? DEFAULT_SFTP_CONFIG
  const sftpDeps: SftpServiceDependencies = {
    getSSHClient: (connectionId) => {
      const result = ssh.getConnectionStatus(connectionId)
      if (result.ok && result.value !== null) {
        return result.value.client
      }
      return undefined
    }
  }
  const sftp = sftpConfig.backend === 'shell'
    ? createShellFileService(sftpConfig, sftpDeps)
    : createSftpService(sftpConfig, sftpDeps)

  // Create telnet service if enabled
  let telnet: TelnetProtocolService | undefined
  if (deps.config.telnet?.enabled === true) {
    telnet = new TelnetServiceImpl(deps)
  }

  const services: Services = {
    auth,
    ssh,
    terminal,
    session,
    sftp,
  }

  if (telnet !== undefined) {
    services.telnet = telnet
  }

  if (hostKey !== undefined) {
    services.hostKey = hostKey
  }

  factoryLogger('Services created successfully')
  return services
}

/**
 * Create a logger instance
 */
export function createLogger(
  config: Config,
  namespace?: string
): Logger {
  // Use provided namespace or get from config
  const logNamespace = namespace ?? config.logging?.namespace ?? 'webssh2'
  return new DefaultLogger(logNamespace)
}

export function createServiceStructuredLogger(
  config: Config,
  options: StructuredLoggerOptions = {}
): StructuredLogger {
  const namespace = options.namespace ?? 'webssh2:services'
  return createAppStructuredLogger({
    ...options,
    namespace,
    config
  })
}

/**
 * Create a session store
 */
export function createSessionStore(config: Config): SessionStore {
  const maxHistorySize = config.session.maxHistorySize ?? 100
  return new SessionStore({ maxHistorySize })
}
