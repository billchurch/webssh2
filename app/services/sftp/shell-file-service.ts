/**
 * Shell File Service
 *
 * Implements the FileService interface using shell commands (ls, cat, echo)
 * via SSH exec, for BusyBox/dropbear devices that don't support the SFTP
 * subsystem.
 *
 * @module services/sftp/shell-file-service
 */

import type { Client as SSH2Client, ClientChannel } from 'ssh2'
import type { ConnectionId, SessionId, TransferId } from '../../types/branded.js'
import type { Result } from '../../types/result.js'
import type { SftpConfig } from '../../types/config.js'
import type {
  SftpDirectoryResponse,
  SftpStatResponse,
  SftpOperationResponse,
  SftpUploadReadyResponse,
  SftpUploadAckResponse,
  SftpDownloadReadyResponse,
  SftpCompleteResponse
} from '../../types/contracts/v1/sftp.js'
import type { FileService } from './file-service.js'
import type {
  SftpServiceError,
  SftpServiceDependencies,
  UploadStartRequest,
  UploadChunkRequest,
  DownloadStartRequest,
  DownloadStreamCallbacks
} from './sftp-service.js'
import {
  createTransferManager,
  type TransferManager,
  type ManagedTransfer,
  type TransferError
} from './transfer-manager.js'
import { ok, err } from '../../utils/result.js'
import {
  SFTP_ERROR_CODES,
  SFTP_ERROR_MESSAGES,
  SFTP_LIMITS
} from '../../constants/sftp.js'
import { BoundedOutput } from './shell-output.js'
import { ShellDownload } from './shell-download.js'
import {
  validateOperationPath,
  getDownloadPath,
  startUploadTransfer,
  validateAndStartDownload,
  validateUploadPreFlight,
  mapChunkUpdateError,
  buildCompleteResponse,
  createProgressReporter
} from './file-service-shared.js'
import {
  buildListCommand,
  buildStatCommand,
  buildReadFileCommand,
  buildWriteFileCommand,
  buildHomeCommand,
  resolveHomePath,
  parseDirectoryListing,
  parseStatEntry
} from './shell-commands.js'
import debug from 'debug'
import { createResourceBudgets, type ResourceBudget, type ResourceBudgets } from '../resource-budget.js'

const logger = debug('webssh2:services:sftp:shell')

/**
 * Per-connection state for the shell backend
 */
interface ShellSession {
  readonly connectionId: ConnectionId
  readonly sessionId: SessionId
  /** Cached home directory path (resolved via `echo ~`) */
  homeDir: string | null
  lastActivity: number
}

/**
 * Active upload stream state
 */
interface UploadStream {
  readonly stream: ClientChannel
  readonly transferId: TransferId
  bytesWritten: number
}

/**
 * Shell File Service Implementation
 *
 * Uses shell commands (ls, cat) via client.exec() to provide file
 * operations on devices without SFTP subsystem support.
 */
export class ShellFileService implements FileService {
  private readonly sessions = new Map<ConnectionId, ShellSession>()
  private readonly transferManager: TransferManager
  private readonly config: SftpConfig
  private readonly deps: SftpServiceDependencies
  private readonly uploadStreams = new Map<TransferId, UploadStream>()
  private readonly activeDownloads = new Map<TransferId, ShellDownload>()

  private readonly budgets: ResourceBudgets

  constructor(config: SftpConfig, deps: SftpServiceDependencies) {
    this.config = config
    this.deps = deps
    this.budgets = deps.budgets ?? createResourceBudgets({})
    this.transferManager = createTransferManager({
      maxConcurrentTransfers: config.maxConcurrentTransfers,
      defaultRateLimitBytesPerSec: config.transferRateLimitBytesPerSec
    })
  }

  isEnabled(): boolean {
    return this.config.enabled
  }

  async listDirectory(
    connectionId: ConnectionId,
    sessionId: SessionId,
    path: string,
    showHidden: boolean = false
  ): Promise<Result<SftpDirectoryResponse, SftpServiceError>> {
    const setup = await this.setupOperation({ connectionId, sessionId, path, checkExtension: false, startAtAllowedPath: true })
    if (!setup.ok) {
      return setup
    }

    const { client, resolvedPath } = setup.value
    const command = buildListCommand(resolvedPath, showHidden)
    const execResult = await this.executeCommand(client, command)

    if (!execResult.ok) {
      return err(execResult.error)
    }

    const entries = parseDirectoryListing(execResult.value.stdout, resolvedPath)
    return ok({ path: resolvedPath, entries })
  }

  async stat(
    connectionId: ConnectionId,
    sessionId: SessionId,
    path: string
  ): Promise<Result<SftpStatResponse, SftpServiceError>> {
    const setup = await this.setupOperation({ connectionId, sessionId, path, checkExtension: false })
    if (!setup.ok) {
      return setup
    }

    const { client, resolvedPath } = setup.value
    const command = buildStatCommand(resolvedPath)
    const execResult = await this.executeCommand(client, command)

    if (!execResult.ok) {
      return err(execResult.error)
    }

    const entry = parseStatEntry(execResult.value.stdout, resolvedPath)
    if (entry === null) {
      return err({
        code: 'SFTP_NOT_FOUND',
        message: 'Could not parse file information',
        path: resolvedPath
      })
    }

    return ok({ path: resolvedPath, entry })
  }

  mkdir(
    _connectionId: ConnectionId,
    _sessionId: SessionId,
    _path: string,
    _mode?: number
  ): Promise<Result<SftpOperationResponse, SftpServiceError>> {
    return Promise.resolve(err({
      code: 'SFTP_INVALID_REQUEST',
      message: 'mkdir is not supported with the shell backend'
    }))
  }

  delete(
    _connectionId: ConnectionId,
    _sessionId: SessionId,
    _path: string,
    _recursive?: boolean
  ): Promise<Result<SftpOperationResponse, SftpServiceError>> {
    return Promise.resolve(err({
      code: 'SFTP_INVALID_REQUEST',
      message: 'delete is not supported with the shell backend'
    }))
  }

  async startUpload(
    request: UploadStartRequest
  ): Promise<Result<SftpUploadReadyResponse, SftpServiceError>> {
    // Validate file size and filename (upload-specific checks before common setup)
    const preFlightResult = validateUploadPreFlight(request, this.config.maxFileSize)
    if (!preFlightResult.ok) {
      return err(preFlightResult.error)
    }

    const setup = await this.setupOperation({
      connectionId: request.connectionId,
      sessionId: request.sessionId,
      path: request.remotePath,
      checkExtension: true,
      transferId: request.transferId
    })
    if (!setup.ok) {
      return setup
    }

    const { client, resolvedPath } = setup.value

    // Check if file exists (if not overwriting)
    if (request.overwrite !== true) {
      const statCommand = buildStatCommand(resolvedPath)
      const statResult = await this.executeCommand(client, statCommand)
      if (statResult.ok) {
        return err({
          code: 'SFTP_ALREADY_EXISTS',
          message: SFTP_ERROR_MESSAGES[SFTP_ERROR_CODES.ALREADY_EXISTS],
          path: resolvedPath,
          transferId: request.transferId
        })
      }
      // File not found is the expected case when not overwriting
    }

    // Start tracking transfer
    const transferResult = startUploadTransfer(
      this.transferManager, request, resolvedPath, this.config.transferRateLimitBytesPerSec
    )
    if (!transferResult.ok) {
      return transferResult
    }

    // Open a cat > file stream via exec
    const catCommand = buildWriteFileCommand(resolvedPath)

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.transferManager.cancelTransfer(request.transferId)
        resolve(err({
          code: 'SFTP_TIMEOUT',
          message: 'Upload start timeout',
          transferId: request.transferId
        }))
      }, this.config.timeout)

      client.exec(catCommand, (execErr: Error | undefined, stream: ClientChannel) => {
        clearTimeout(timeout)

        if (execErr !== undefined) {
          this.transferManager.cancelTransfer(request.transferId)
          resolve(err({
            code: 'SFTP_PERMISSION_DENIED',
            message: execErr.message,
            path: resolvedPath,
            transferId: request.transferId
          }))
          return
        }

        // Store stream for later chunk writes
        this.uploadStreams.set(request.transferId, {
          stream,
          transferId: request.transferId,
          bytesWritten: 0
        })

        this.transferManager.activateTransfer(request.transferId)

        logger('Upload started (shell):', request.transferId, resolvedPath)
        resolve(ok({
          transferId: request.transferId,
          chunkSize: this.config.chunkSize,
          maxConcurrentChunks: 1
        }))
      })
    })
  }

  async processUploadChunk(
    request: UploadChunkRequest
  ): Promise<Result<SftpUploadAckResponse, SftpServiceError>> {
    const uploadInfo = this.uploadStreams.get(request.transferId)
    if (uploadInfo === undefined) {
      return err({
        code: 'SFTP_INVALID_REQUEST',
        message: 'Transfer not found or already completed',
        transferId: request.transferId
      })
    }

    // Update transfer progress
    const updateResult = this.transferManager.updateProgress(
      request.transferId,
      request.chunkIndex,
      request.data.length
    )

    if (!updateResult.ok) {
      if (updateResult.error.code === 'SIZE_EXCEEDED') {
        // Stop the upload: close the remote file as a cancel does
        this.cancelUpload(request.transferId)
      }
      return err(mapChunkUpdateError(updateResult.error, request.transferId))
    }

    const transfer = updateResult.value

    // Write chunk to stdin of cat process
    return new Promise((resolve) => {
      const writeOk = uploadInfo.stream.write(request.data, (writeErr?: Error | null) => {
        if (writeErr !== undefined && writeErr !== null) {
          this.cleanupUpload(request.transferId)
          resolve(err({
            code: 'SFTP_CHUNK_ERROR',
            message: writeErr.message,
            transferId: request.transferId
          }))
          return
        }

        uploadInfo.bytesWritten += request.data.length

        if (request.isLast) {
          // Close stdin to signal end of file
          uploadInfo.stream.end()
          this.uploadStreams.delete(request.transferId)
        }

        resolve(ok({
          transferId: request.transferId,
          chunkIndex: request.chunkIndex,
          bytesReceived: transfer.bytesTransferred
        }))
      })

      // If write returns false, the buffer is full - but we still wait for the callback
      if (!writeOk && !request.isLast) {
        // Backpressure: wait for drain before continuing
        uploadInfo.stream.once('drain', () => {
          // The write callback will still fire, so we don't resolve here
        })
      }
    })
  }

  completeUpload(transferId: TransferId): Result<SftpCompleteResponse, SftpServiceError> {
    const result = this.transferManager.completeTransfer(transferId)
    if (!result.ok) {
      return err({
        code: 'SFTP_INVALID_REQUEST',
        message: result.error.message,
        transferId
      })
    }

    this.cleanupUpload(transferId)
    logger('Upload completed (shell):', transferId)

    return ok(buildCompleteResponse(transferId, 'upload', result.value))
  }

  cancelUpload(transferId: TransferId): Result<void, SftpServiceError> {
    this.cleanupUpload(transferId)
    this.transferManager.cancelTransfer(transferId)
    logger('Upload cancelled (shell):', transferId)
    return ok(undefined)
  }

  verifyTransferOwnership(
    transferId: TransferId,
    sessionId: SessionId
  ): Result<ManagedTransfer, TransferError> {
    return this.transferManager.verifyOwnership(transferId, sessionId)
  }

  async startDownload(
    request: DownloadStartRequest
  ): Promise<Result<SftpDownloadReadyResponse, SftpServiceError>> {
    const setup = await this.setupOperation({
      connectionId: request.connectionId,
      sessionId: request.sessionId,
      path: request.remotePath,
      checkExtension: true,
      transferId: request.transferId
    })
    if (!setup.ok) {
      return setup
    }

    const { client, resolvedPath } = setup.value

    // Stat the file to get size and verify it's a file
    const statCommand = buildStatCommand(resolvedPath)
    const statResult = await this.executeCommand(client, statCommand)
    if (!statResult.ok) {
      return err({
        ...statResult.error,
        transferId: request.transferId
      })
    }

    const fileInfo = parseStatEntry(statResult.value.stdout, resolvedPath)
    if (fileInfo === null) {
      return err({
        code: 'SFTP_NOT_FOUND',
        message: 'File not found',
        path: resolvedPath,
        transferId: request.transferId
      })
    }

    // Validate file info, start tracking transfer, and build response
    const downloadResult = validateAndStartDownload(
      this.transferManager, this.config, request, resolvedPath, fileInfo
    )
    if (downloadResult.ok) {
      logger('Download started (shell):', request.transferId, resolvedPath)
    }

    return downloadResult
  }

  async streamDownloadChunks(
    connectionId: ConnectionId,
    transferId: TransferId,
    _fileSize: number,
    callbacks: DownloadStreamCallbacks
  ): Promise<void> {
    const remotePathResult = getDownloadPath(this.transferManager, transferId)
    if (!remotePathResult.ok) {
      callbacks.onError(remotePathResult.error)
      return
    }
    const remotePath = remotePathResult.value

    const session = this.sessions.get(connectionId)
    if (session === undefined) {
      callbacks.onError({
        code: 'SFTP_NO_CONNECTION',
        message: 'Shell session not found',
        transferId
      })
      return
    }

    const client = this.deps.getSSHClient(connectionId)
    if (client === undefined) {
      callbacks.onError({
        code: 'SFTP_NO_CONNECTION',
        message: 'SSH client not found',
        transferId
      })
      return
    }

    const transfer = this.transferManager.getTransfer(transferId)
    if (transfer === undefined) {
      callbacks.onError({ code: 'SFTP_INVALID_REQUEST', message: 'Download not started', transferId })
      return
    }

    const channel = await this.openReadChannel(client, remotePath)
    if (!channel.ok) {
      this.transferManager.cancelTransfer(transferId)
      callbacks.onError({ ...channel.error, path: remotePath, transferId })
      return
    }

    const download = this.createShellDownload(channel.value, transferId, remotePath, callbacks)
    this.activeDownloads.set(transferId, download)
    this.transferManager.holdSlot(transferId, transfer.sessionId)
    try {
      await download.run()
    } finally {
      this.activeDownloads.delete(transferId)
      this.transferManager.releaseSlot(transferId)
    }
  }

  private openReadChannel(
    client: SSH2Client,
    remotePath: string
  ): Promise<Result<ClientChannel, SftpServiceError>> {
    return new Promise((resolve) => {
      client.exec(buildReadFileCommand(remotePath), (execErr: Error | undefined, stream: ClientChannel) => {
        if (execErr !== undefined) {
          resolve(err({ code: 'SFTP_PERMISSION_DENIED', message: execErr.message }))
          return
        }
        // Error output from cat is logged, never kept
        stream.stderr.on('data', (data: Buffer) => {
          logger('Download stderr: %d bytes', data.length)
        })
        resolve(ok(stream))
      })
    })
  }

  private createShellDownload(
    channel: ClientChannel,
    transferId: TransferId,
    remotePath: string,
    callbacks: DownloadStreamCallbacks
  ): ShellDownload {
    const reportProgress = createProgressReporter(
      () => this.transferManager.getProgress(transferId),
      callbacks.onProgress
    )

    return new ShellDownload({
      channel,
      transferId,
      chunkSize: this.config.chunkSize,
      maxBytes: this.config.maxFileSize,
      isActive: () => this.transferManager.isActive(transferId),
      onChunk: async (chunk) => {
        this.transferManager.updateProgress(transferId, chunk.chunkIndex, chunk.data.length)
        await callbacks.onChunk(chunk)
        reportProgress()
      },
      onComplete: () => {
        const completeResult = this.transferManager.completeTransfer(transferId)
        if (completeResult.ok) {
          callbacks.onComplete(buildCompleteResponse(transferId, 'download', completeResult.value))
        }
        logger('Download completed (shell):', transferId)
      },
      onFailure: (failure) => {
        this.transferManager.cancelTransfer(transferId)
        callbacks.onError({
          code: failure.kind === 'too-large' ? 'SFTP_FILE_TOO_LARGE' : 'SFTP_CHUNK_ERROR',
          message: failure.message,
          path: remotePath,
          transferId
        })
      }
    })
  }

  cancelDownload(transferId: TransferId): Result<void, SftpServiceError> {
    this.transferManager.cancelTransfer(transferId)
    this.activeDownloads.get(transferId)?.stop()
    logger('Download cancelled (shell):', transferId)
    return ok(undefined)
  }

  closeSession(connectionId: ConnectionId): void {
    this.sessions.delete(connectionId)
    logger('Shell session closed:', connectionId)
  }

  cancelSessionTransfers(sessionId: SessionId): void {
    this.transferManager.cancelSessionTransfers(sessionId)
  }

  // ============================================================================
  // Private Helpers
  // ============================================================================

  /**
   * Common setup for all operations: validates config, path, session, and resolves tilde
   */
  private async setupOperation(options: {
    connectionId: ConnectionId
    sessionId: SessionId
    path: string
    checkExtension: boolean
    transferId?: TransferId
    startAtAllowedPath?: boolean
  }): Promise<Result<{ client: SSH2Client; resolvedPath: string }, SftpServiceError>> {
    const client = this.deps.getSSHClient(options.connectionId)
    const noConnection: SftpServiceError = {
      code: 'SFTP_NO_CONNECTION',
      message: SFTP_ERROR_MESSAGES[SFTP_ERROR_CODES.NO_CONNECTION],
      transferId: options.transferId
    }

    // Validate enabled + path (against the home directory when allowedPaths needs it)
    const preflight = await validateOperationPath(this.config, options, () => {
      if (client === undefined) {
        return Promise.resolve(err(noConnection))
      }
      this.ensureSession(options.connectionId, options.sessionId)
      return this.resolveTildePath(options.connectionId, client, '~')
    })
    if (!preflight.ok) {
      return preflight
    }

    if (client === undefined) {
      return err(noConnection)
    }

    // Ensure session exists
    this.ensureSession(options.connectionId, options.sessionId)

    // Resolve tilde paths
    const resolvedPath = await this.resolveTildePath(options.connectionId, client, preflight.value)
    if (!resolvedPath.ok) {
      return err({ ...resolvedPath.error, transferId: options.transferId })
    }

    return ok({ client, resolvedPath: resolvedPath.value })
  }

  private ensureSession(connectionId: ConnectionId, sessionId: SessionId): void {
    if (!this.sessions.has(connectionId)) {
      this.sessions.set(connectionId, {
        connectionId,
        sessionId,
        homeDir: null,
        lastActivity: Date.now()
      })
    }
    const session = this.sessions.get(connectionId)
    if (session !== undefined) {
      session.lastActivity = Date.now()
    }
  }

  /**
   * Resolve tilde (~) in paths by executing `echo ~` on the remote.
   * Home directory is cached per session.
   */
  private async resolveTildePath(
    connectionId: ConnectionId,
    client: SSH2Client,
    path: string
  ): Promise<Result<string, SftpServiceError>> {
    if (path !== '~' && !path.startsWith('~/')) {
      return ok(path)
    }

    const session = this.sessions.get(connectionId)
    if (session === undefined) {
      return err({
        code: 'SFTP_NO_CONNECTION',
        message: 'Session not found'
      })
    }

    // Use cached home dir if available
    if (session.homeDir !== null) {
      const resolved = path === '~' ? session.homeDir : `${session.homeDir}/${path.slice(2)}`
      return ok(resolved)
    }

    // Resolve home directory via echo ~
    const command = buildHomeCommand()
    const result = await this.executeCommand(client, command)
    if (!result.ok) {
      return err(result.error)
    }

    const homeDir = resolveHomePath(result.value.stdout)
    if (homeDir === '' || !homeDir.startsWith('/')) {
      return err({
        code: 'SFTP_SESSION_ERROR',
        message: 'Failed to resolve home directory'
      })
    }

    session.homeDir = homeDir
    logger('Resolved home directory: %s', homeDir)

    const resolved = path === '~' ? homeDir : `${homeDir}/${path.slice(2)}`
    return ok(resolved)
  }

  /**
   * Execute a shell command and capture stdout/stderr.
   *
   * Output is capped (SFTP_LIMITS.MAX_SHELL_COMMAND_OUTPUT_BYTES and
   * MAX_SHELL_COMMAND_STDERR_BYTES): past the cap, or on timeout, the channel
   * is closed and an error returned. The result is settled once.
   */
  private executeCommand(
    client: SSH2Client,
    command: string
  ): Promise<Result<CommandOutput, SftpServiceError>> {
    return new Promise((resolve) => {
      let settled = false
      let channel: ClientChannel | null = null
      const finish = (result: Result<CommandOutput, SftpServiceError>): void => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timeout)
        if (!result.ok) {
          closeChannel(channel)
        }
        resolve(result)
      }
      const timeout = setTimeout(() => {
        finish(err({ code: 'SFTP_TIMEOUT', message: 'Command execution timeout' }))
      }, this.config.timeout)

      client.exec(command, (execErr: Error | undefined, stream: ClientChannel) => {
        if (execErr !== undefined) {
          finish(err(mapExecError(execErr)))
          return
        }
        channel = stream
        if (settled) {
          closeChannel(stream)
          return
        }
        collectCommandOutput(stream, finish, this.budgets.execOutput, {
          owner: this.budgets.owners.get(client),
          tag: client
        })
      })
    })
  }

  private cleanupUpload(transferId: TransferId): void {
    const uploadInfo = this.uploadStreams.get(transferId)
    if (uploadInfo !== undefined) {
      try {
        uploadInfo.stream.destroy()
      } catch {
        // Ignore close errors
      }
      this.uploadStreams.delete(transferId)
    }
  }
}

interface CommandOutput {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

const OUTPUT_TOO_LARGE: SftpServiceError = {
  code: 'SFTP_SESSION_ERROR',
  message: 'Command output exceeds the size limit'
}

const SERVER_BUSY: SftpServiceError = {
  code: 'SFTP_RATE_LIMITED',
  message: 'Server busy: command output limit reached'
}

/** Close an exec channel; a channel that is already gone is ignored */
function closeChannel(channel: ClientChannel | null): void {
  if (channel === null) {
    return
  }
  try {
    channel.destroy()
  } catch {
    // Nothing to do: the channel is already closed
  }
}

/**
 * Collect a command's output within the limits and settle on close. What
 * the command holds also counts against the process-wide budget: a command
 * that cannot grow, or that is evicted for a smaller one, fails as busy.
 */
function collectCommandOutput(
  stream: ClientChannel,
  finish: (result: Result<CommandOutput, SftpServiceError>) => void,
  budget: ResourceBudget,
  holder: { readonly owner: string | undefined; readonly tag: object }
): void {
  const stdout = new BoundedOutput(SFTP_LIMITS.MAX_SHELL_COMMAND_OUTPUT_BYTES)
  const stderr = new BoundedOutput(SFTP_LIMITS.MAX_SHELL_COMMAND_STDERR_BYTES)
  const settle = (result: Result<CommandOutput, SftpServiceError>): void => {
    handle.release()
    finish(result)
  }
  const handle = budget.open({ ...holder, evict: () => { settle(err(SERVER_BUSY)) } })
  const keep = (output: BoundedOutput, data: Buffer): void => {
    if (!output.append(data).ok) {
      settle(err(OUTPUT_TOO_LARGE))
      return
    }
    if (!handle.grow(data.length).ok) {
      settle(err(SERVER_BUSY))
    }
  }

  stream.on('data', (data: Buffer) => {
    keep(stdout, data)
  })
  stream.stderr.on('data', (data: Buffer) => {
    keep(stderr, data)
  })
  stream.on('close', (code: number) => {
    if (code !== 0) {
      settle(err(mapCommandError(stderr.text(), code)))
      return
    }
    settle(ok({ stdout: stdout.text(), stderr: stderr.text(), code }))
  })
  stream.on('error', (streamErr: Error) => {
    settle(err(mapExecError(streamErr)))
  })
}

/**
 * Map exec error to service error
 */
function mapExecError(error: Error): SftpServiceError {
  const message = error.message.toLowerCase()

  if (message.includes('permission denied') || message.includes('access denied')) {
    return {
      code: 'SFTP_PERMISSION_DENIED',
      message: 'Permission denied'
    }
  }

  return {
    code: 'SFTP_SESSION_ERROR',
    message: error.message
  }
}

/**
 * Map non-zero exit code and stderr to service error
 */
function mapCommandError(stderr: string, _code: number): SftpServiceError {
  const lower = stderr.toLowerCase()

  if (lower.includes('no such file') || lower.includes('not found') || lower.includes('cannot access')) {
    return {
      code: 'SFTP_NOT_FOUND',
      message: 'File or directory not found'
    }
  }

  if (lower.includes('permission denied') || lower.includes('access denied')) {
    return {
      code: 'SFTP_PERMISSION_DENIED',
      message: 'Permission denied'
    }
  }

  return {
    code: 'SFTP_SESSION_ERROR',
    message: stderr.trim() === '' ? 'Command failed' : stderr.trim()
  }
}

/**
 * Create a shell file service
 */
export function createShellFileService(
  config: SftpConfig,
  deps: SftpServiceDependencies
): ShellFileService {
  return new ShellFileService(config, deps)
}
