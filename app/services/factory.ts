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
import { createBoundedResolver } from '../ssh/bounded-resolver.js'
import { TelnetServiceImpl } from './telnet/telnet-service.js'
import { createResourceBudgets, type ResourceBudgets } from './resource-budget.js'
import { MEMORY_BACKSTOP } from '../constants/core.js'
import { ConnectionLedger, resolveConnectionLimits } from './connection-limits.js'
import { PreLoginLimit, resolvePreLoginCapacity, resolvePreLoginMaxBytes } from './pre-login-limit.js'
import { SessionSlots, resolveSessionCapacity, resolveSessionsPerClient } from './session-capacity.js'
import { totalmem } from 'node:os'
import {
  MemoryBackstop,
  createProcessMemorySource,
  resolveGarbageCollector,
  resolveMemoryThresholds,
  type BackstopReport,
  type GarbageCollector,
  type MemorySource,
  type ShedLimits
} from './memory-backstop.js'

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
  /** The memory backstop's memory source, shedding limits and collector (tests) */
  memory?: { source?: MemorySource; limits?: ShedLimits; collector?: GarbageCollector | null }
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
    createStructuredLogger: (options) => createServiceStructuredLogger(config, options),
    // One set of name lookup limits for SSH and telnet together
    resolveHost: createBoundedResolver(config.dns ?? {})
  })
  const source = deps.memory?.source ?? createProcessMemorySource()
  services.memory = createMemoryBackstop(config, services.budgets, { ...deps.memory, source })
  services.sessionSlots = createSessionSlots(config, source)
  services.preLogin = createPreLoginLimit(config, source)
  return {
    services,
    store,
    dispose: (): void => {
      factoryLogger('Disposing services')
      services.memory?.stop()
      store.clear()
    }
  }
}

/** The file service (SFTP or shell backend) over the SSH service's connections */
function createFileService(
  config: Config,
  ssh: SSHServiceImpl,
  budgets: ResourceBudgets
): NonNullable<Services['sftp']> {
  const sftpConfig = config.ssh.sftp ?? DEFAULT_SFTP_CONFIG
  const sftpDeps: SftpServiceDependencies = {
    budgets,
    getSSHClient: (connectionId) => {
      const result = ssh.getConnectionStatus(connectionId)
      if (result.ok && result.value !== null) {
        return result.value.client
      }
      return undefined
    }
  }
  return sftpConfig.backend === 'shell'
    ? createShellFileService(sftpConfig, sftpDeps)
    : createSftpService(sftpConfig, sftpDeps)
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
  if (hostKey?.serverStoreMissing === true) {
    deps.logger.warn(
      'Host key server store database not found; it holds no keys, so every host is unknown to it',
      { dbPath: hostKeyConfig.serverStore.dbPath }
    )
  }

  // One set of process-wide budgets, shared by every service and socket
  const budgets = createResourceBudgets(deps.config)

  // Create service implementations
  const auth = new AuthServiceImpl(deps, deps.store)
  const ssh = new SSHServiceImpl(deps, deps.store, hostKey, budgets)
  const terminal = new TerminalServiceImpl(deps, deps.store)
  const session = new SessionServiceImpl(deps, deps.store)

  const sftp = createFileService(deps.config, ssh, budgets)

  // Create telnet service if enabled
  let telnet: TelnetProtocolService | undefined
  if (deps.config.telnet?.enabled === true) {
    telnet = new TelnetServiceImpl(deps)
  }

  const services: Services = {
    budgets,
    connections: new ConnectionLedger(resolveConnectionLimits(deps.config)),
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

/** The pre-login message limit, with room for connections derived from memory */
function createPreLoginLimit(config: Config, source: MemorySource): PreLoginLimit {
  const memoryLimit = source.ceiling().processLimit ?? totalmem()
  const capacity = resolvePreLoginCapacity(config, memoryLimit)
  factoryLogger('Connections before login: at most %d', capacity)
  return new PreLoginLimit(resolvePreLoginMaxBytes(config), undefined, capacity)
}

/**
 * Session slots, derived from the cgroup memory limit (else the machine's
 * memory) unless ssh.maxSessions is set
 */
function createSessionSlots(config: Config, source: MemorySource): SessionSlots {
  const memoryLimit = source.ceiling().processLimit ?? totalmem()
  const capacity = resolveSessionCapacity(config, memoryLimit)
  const perClient = resolveSessionsPerClient(config, capacity)
  factoryLogger('Session capacity: %d, %d per client (memory limit %d bytes)', capacity, perClient, memoryLimit)
  return new SessionSlots(capacity, perClient)
}

/**
 * The process-level memory backstop. Each tick also sweeps the queued-output
 * and queued-input budgets, so holders that grow without reporting (a paused
 * stream filling its buffer) are caught on the same clock.
 */
function createMemoryBackstop(
  config: Config,
  budgets: ResourceBudgets,
  overrides: CreateServicesOverrides['memory']
): MemoryBackstop {
  const logger = createServiceStructuredLogger(config, { namespace: 'webssh2:services:memory' })
  const collector = overrides?.collector === undefined ? resolveGarbageCollector() : overrides.collector
  factoryLogger('Forced garbage collection: %s', collector?.kind ?? 'unavailable')
  let ticks = 0
  return new MemoryBackstop({
    thresholds: resolveMemoryThresholds(config),
    source: overrides?.source ?? createProcessMemorySource(),
    ...(overrides?.limits === undefined ? {} : { limits: overrides.limits }),
    ...(collector === null ? {} : { collectGarbage: collector.collect }),
    onTick: () => {
      // Re-measuring every holder costs a walk over all sockets: once a second
      ticks = (ticks + 1) % MEMORY_BACKSTOP.SWEEP_EVERY_TICKS
      if (ticks === 0) {
        budgets.queuedOutput.sweep()
        budgets.queuedInput.sweep()
      }
    },
    report: (report) => {
      const entry = {
        event: 'memory_pressure' as const,
        message: memoryReportMessage(report.event),
        data: {
          state: report.event,
          pressure_percent: report.pressurePercent,
          sockets: report.sockets,
          shed: report.shed,
          refused: report.refused,
          forced_gc: report.collections,
          gc_method: collector?.kind ?? 'none'
        }
      }
      if (report.event === 'memory_normal') {
        logger.info(entry)
      } else {
        logger.warn(entry)
      }
    }
  })
}

function memoryReportMessage(event: BackstopReport['event']): string {
  switch (event) {
    case 'memory_high':
      return 'Memory above high-water mark; refusing new sockets and logins'
    case 'memory_shed':
      return 'Memory above high-water mark; shedding the sockets holding the most'
    case 'memory_normal':
      return 'Memory below low-water mark; accepting new sockets again'
    default: {
      const unhandled: never = event
      return unhandled
    }
  }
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
