/**
 * SFTP Service
 *
 * Main orchestration service for SFTP file transfer operations.
 * Coordinates between session management, path validation, rate limiting,
 * and transfer tracking.
 *
 * @module services/sftp/sftp-service
 */

import type { Client as SSH2Client, SFTPWrapper } from 'ssh2'
import type { ConnectionId, SessionId, TransferId } from '../../types/branded.js'
import type { Result } from '../../types/result.js'
import type { SftpConfig } from '../../types/config.js'
import type {
  SftpErrorCode,
  SftpDirectoryResponse,
  SftpStatResponse,
  SftpOperationResponse,
  SftpUploadReadyResponse,
  SftpUploadAckResponse,
  SftpDownloadReadyResponse,
  SftpProgressResponse,
  SftpCompleteResponse
} from '../../types/contracts/v1/sftp.js'
import type { FileService } from './file-service.js'
import { ok, err } from '../../utils/result.js'
import {
  SFTP_DEFAULTS,
  SFTP_ERROR_CODES,
  SFTP_ERROR_MESSAGES,
  SFTP_LIMITS
} from '../../constants/sftp.js'
import {
  DownloadPipeline,
  computeReadWindow,
  type DownloadPipelineFailure,
  type ReadAheadBudget
} from './download-pipeline.js'
import {
  createSftpSessionManager,
  type SftpSession,
  type SftpSessionError,
  type SftpSessionManager
} from './sftp-session.js'
import {
  createTransferManager,
  type TransferManager,
  type ManagedTransfer,
  type TransferError
} from './transfer-manager.js'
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
import debug from 'debug'
import { createResourceBudgets, type ResourceBudgets } from '../resource-budget.js'

const logger = debug('webssh2:services:sftp')

/**
 * SFTP service error with typed code
 */
export interface SftpServiceError {
  readonly code: SftpErrorCode
  readonly message: string
  readonly path?: string | undefined
  readonly transferId?: TransferId | undefined
  readonly fileName?: string | undefined
}

/**
 * Dependencies for the SFTP service
 */
export interface SftpServiceDependencies {
  /** Get SSH client for a connection */
  getSSHClient: (connectionId: ConnectionId) => SSH2Client | undefined
  /** Process-wide budgets; a service without them gets its own */
  budgets?: ResourceBudgets
}

/**
 * Upload start request
 */
export interface UploadStartRequest {
  readonly transferId: TransferId
  readonly sessionId: SessionId
  readonly connectionId: ConnectionId
  readonly remotePath: string
  readonly fileName: string
  readonly fileSize: number
  readonly mimeType?: string
  readonly overwrite?: boolean
}

/**
 * Upload chunk request
 */
export interface UploadChunkRequest {
  readonly transferId: TransferId
  readonly chunkIndex: number
  readonly data: Buffer
  readonly isLast: boolean
}

/**
 * Download start request
 */
export interface DownloadStartRequest {
  readonly transferId: TransferId
  readonly sessionId: SessionId
  readonly connectionId: ConnectionId
  readonly remotePath: string
}

/**
 * Download chunk data emitted during streaming
 */
export interface DownloadChunkData {
  readonly transferId: TransferId
  readonly chunkIndex: number
  readonly data: Buffer
  readonly isLast: boolean
}

/**
 * Callbacks for download streaming
 */
export interface DownloadStreamCallbacks {
  /** Called for each chunk */
  onChunk: (chunk: DownloadChunkData) => void | Promise<void>
  /** Called periodically with progress */
  onProgress: (progress: SftpProgressResponse) => void
  /** Called when download completes */
  onComplete: (result: SftpCompleteResponse) => void
  /** Called on error */
  onError: (error: SftpServiceError) => void
}

/**
 * Context for an SFTP operation after validation and setup
 */
interface OperationContext {
  readonly session: SftpSession
  readonly resolvedPath: string
}

/**
 * Options for setting up an operation
 */
interface OperationSetupOptions {
  readonly connectionId: ConnectionId
  readonly sessionId: SessionId
  readonly path: string
  /** Whether to check file extension against blocked list */
  readonly checkExtension: boolean
  /** Optional transfer ID for error context */
  readonly transferId?: TransferId
  /** A listing of `~` begins at the first allowed path when home is not allowed */
  readonly startAtAllowedPath?: boolean
}

/**
 * SFTP Service Implementation
 *
 * Provides high-level SFTP operations with:
 * - Path validation and security
 * - Rate limiting
 * - Progress tracking
 * - Error handling with typed errors
 */
export class SftpService implements FileService {
  private readonly sessionManager: SftpSessionManager
  private readonly transferManager: TransferManager
  private readonly config: SftpConfig
  private readonly deps: SftpServiceDependencies

  // Active file handles for uploads
  private readonly uploadHandles = new Map<TransferId, { handle: Buffer; sftp: SFTPWrapper }>()

  // Running download pipelines, stopped on cancel and cleanup
  private readonly activeDownloads = new Map<TransferId, DownloadPipeline>()

  private readonly budgets: ResourceBudgets

  constructor(config: SftpConfig, deps: SftpServiceDependencies) {
    this.config = config
    this.deps = deps
    this.budgets = deps.budgets ?? createResourceBudgets({})
    this.sessionManager = createSftpSessionManager({ timeout: config.timeout })
    this.transferManager = createTransferManager({
      maxConcurrentTransfers: config.maxConcurrentTransfers,
      defaultRateLimitBytesPerSec: config.transferRateLimitBytesPerSec
    })
  }

  /**
   * Check if SFTP is enabled
   */
  isEnabled(): boolean {
    return this.config.enabled
  }

  /**
   * Resolve path if it contains ~ (SFTP subsystem doesn't expand shell shortcuts)
   */
  private async resolveTildePath(
    session: SftpSession,
    path: string
  ): Promise<Result<string, SftpServiceError>> {
    if (path === '~' || path.startsWith('~/')) {
      const expandResult = await this.sessionManager.expandTildePath(session, path)
      if (!expandResult.ok) {
        return err(mapSessionError(expandResult.error))
      }
      logger('Resolved path %s to %s', path, expandResult.value)
      return ok(expandResult.value)
    }
    return ok(path)
  }

  /**
   * The remote home directory, which is the SFTP session's working directory
   * (the same lookup expandTildePath uses)
   */
  private async lookupHomeDir(session: SftpSession): Promise<Result<string, SftpServiceError>> {
    const homeResult = await this.sessionManager.realpath(session, '.')
    return homeResult.ok ? homeResult : err(mapSessionError(homeResult.error))
  }

  /**
   * Common setup for SFTP operations: validates enabled, path, session, and resolves tilde
   *
   * This consolidates the duplicated validation/setup logic across all SFTP operations.
   */
  private async setupOperation(
    options: OperationSetupOptions
  ): Promise<Result<OperationContext, SftpServiceError>> {
    // Validate enabled + path (against the home directory when allowedPaths needs it)
    const preflight = await validateOperationPath(this.config, options, async () => {
      const session = await this.ensureSession(options.connectionId, options.sessionId)
      return session.ok ? this.lookupHomeDir(session.value) : session
    })
    if (!preflight.ok) {
      return preflight
    }

    // Get or create session
    const sessionResult = await this.ensureSession(options.connectionId, options.sessionId)
    if (!sessionResult.ok) {
      return err({ ...sessionResult.error, transferId: options.transferId })
    }

    // Resolve ~ paths
    const resolveResult = await this.resolveTildePath(sessionResult.value, preflight.value)
    if (!resolveResult.ok) {
      return err({ ...resolveResult.error, transferId: options.transferId })
    }

    return ok({
      session: sessionResult.value,
      resolvedPath: resolveResult.value
    })
  }

  /**
   * Ensure SFTP session exists for a connection
   */
  private async ensureSession(
    connectionId: ConnectionId,
    sessionId: SessionId
  ): Promise<Result<SftpSession, SftpServiceError>> {
    // Check for existing session
    const existing = this.sessionManager.getSession(connectionId)
    if (existing !== undefined) {
      return ok(existing)
    }

    // Get SSH client
    const client = this.deps.getSSHClient(connectionId)
    if (client === undefined) {
      return err({
        code: 'SFTP_NO_CONNECTION',
        message: SFTP_ERROR_MESSAGES[SFTP_ERROR_CODES.NO_CONNECTION]
      })
    }

    // Open new session
    const result = await this.sessionManager.openSession(connectionId, sessionId, client)
    if (!result.ok) {
      return err(mapSessionError(result.error))
    }

    return ok(result.value)
  }

  /**
   * List directory contents
   */
  async listDirectory(
    connectionId: ConnectionId,
    sessionId: SessionId,
    path: string,
    showHidden: boolean = false
  ): Promise<Result<SftpDirectoryResponse, SftpServiceError>> {
    const setup = await this.setupOperation({
      connectionId,
      sessionId,
      path,
      checkExtension: false,
      startAtAllowedPath: true
    })
    if (!setup.ok) {
      return setup
    }

    const { session, resolvedPath } = setup.value

    // The entries kept count against the process-wide budget while the
    // listing is read; the reply is then admitted to the output budget
    const client = this.deps.getSSHClient(connectionId)
    const handle = this.budgets.execOutput.open({
      owner: client === undefined ? undefined : this.budgets.owners.get(client),
      tag: client
    })
    const listResult = await this.sessionManager.listDirectory(session, resolvedPath, {
      showHidden,
      budget: { grow: (bytes) => handle.grow(bytes).ok }
    })
    handle.release()

    if (!listResult.ok) {
      return err(mapSessionError(listResult.error))
    }

    const { entries, truncated, omitted } = listResult.value
    return ok({
      path: resolvedPath,
      entries,
      ...(truncated ? { truncated } : {}),
      ...(omitted > 0 ? { omitted } : {})
    })
  }

  /**
   * Get file/directory information
   */
  async stat(
    connectionId: ConnectionId,
    sessionId: SessionId,
    path: string
  ): Promise<Result<SftpStatResponse, SftpServiceError>> {
    const setup = await this.setupOperation({
      connectionId,
      sessionId,
      path,
      checkExtension: false
    })
    if (!setup.ok) {
      return setup
    }

    const { session, resolvedPath } = setup.value

    // Stat file
    const statResult = await this.sessionManager.stat(session, resolvedPath)

    if (!statResult.ok) {
      return err(mapSessionError(statResult.error))
    }

    return ok({
      path: resolvedPath,
      entry: statResult.value
    })
  }

  /**
   * Create a directory
   */
  async mkdir(
    connectionId: ConnectionId,
    sessionId: SessionId,
    path: string,
    mode?: number
  ): Promise<Result<SftpOperationResponse, SftpServiceError>> {
    const setup = await this.setupOperation({
      connectionId,
      sessionId,
      path,
      checkExtension: false
    })
    if (!setup.ok) {
      return setup
    }

    const { session, resolvedPath } = setup.value

    // Create directory
    const mkdirResult = await this.sessionManager.mkdir(
      session,
      resolvedPath,
      mode ?? SFTP_DEFAULTS.DEFAULT_DIR_MODE
    )

    if (!mkdirResult.ok) {
      return err(mapSessionError(mkdirResult.error))
    }

    logger('Directory created:', resolvedPath)
    return ok({
      success: true,
      path: resolvedPath
    })
  }

  /**
   * Delete a file or directory
   */
  async delete(
    connectionId: ConnectionId,
    sessionId: SessionId,
    path: string,
    // Reserved for future recursive directory deletion implementation
    _recursive: boolean = false
  ): Promise<Result<SftpOperationResponse, SftpServiceError>> {
    const setup = await this.setupOperation({
      connectionId,
      sessionId,
      path,
      checkExtension: false
    })
    if (!setup.ok) {
      return setup
    }

    const { session, resolvedPath } = setup.value

    // Stat to determine if file or directory
    const statResult = await this.sessionManager.stat(session, resolvedPath)
    if (!statResult.ok) {
      return err(mapSessionError(statResult.error))
    }

    // Delete based on type (recursive not yet implemented - only removes empty directories)
    const deleteResult = statResult.value.type === 'directory'
      ? await this.sessionManager.rmdir(session, resolvedPath)
      : await this.sessionManager.unlink(session, resolvedPath)

    if (!deleteResult.ok) {
      return err(mapSessionError(deleteResult.error))
    }

    logger('Deleted:', resolvedPath)
    return ok({
      success: true,
      path: resolvedPath
    })
  }

  /**
   * Start an upload
   */
  async startUpload(
    request: UploadStartRequest
  ): Promise<Result<SftpUploadReadyResponse, SftpServiceError>> {
    // Validate file size and filename (upload-specific checks before common setup)
    const preFlightResult = validateUploadPreFlight(request, this.config.maxFileSize)
    if (!preFlightResult.ok) {
      return err(preFlightResult.error)
    }

    // Common setup: enabled check, path validation, session, tilde resolution
    const setup = await this.setupOperation({
      connectionId: request.connectionId,
      sessionId: request.sessionId,
      path: request.remotePath,
      checkExtension: true,
      transferId: request.transferId
    })
    if (!setup.ok) {
      return err({ ...setup.error, fileName: request.fileName })
    }

    const { session, resolvedPath } = setup.value

    // Check if file exists (if not overwriting)
    if (request.overwrite !== true) {
      const statResult = await this.sessionManager.stat(session, resolvedPath)
      if (statResult.ok) {
        return err({
          code: 'SFTP_ALREADY_EXISTS',
          message: SFTP_ERROR_MESSAGES[SFTP_ERROR_CODES.ALREADY_EXISTS],
          path: resolvedPath,
          transferId: request.transferId
        })
      }
    }

    // Start tracking transfer
    const transferResult = startUploadTransfer(
      this.transferManager, request, resolvedPath, this.config.transferRateLimitBytesPerSec
    )
    if (!transferResult.ok) {
      return transferResult
    }

    // Open file for writing
    const sftp = session.sftp
    const flags = request.overwrite === true ? 'w' : 'wx'

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.transferManager.cancelTransfer(request.transferId)
        resolve(err({
          code: 'SFTP_TIMEOUT',
          message: 'Upload start timeout',
          transferId: request.transferId
        }))
      }, this.config.timeout)

      sftp.open(resolvedPath, flags, (openErr: Error | null | undefined, handle: Buffer) => {
        clearTimeout(timeout)

        if (openErr !== null && openErr !== undefined) {
          this.transferManager.cancelTransfer(request.transferId)
          resolve(err({
            code: 'SFTP_PERMISSION_DENIED',
            message: openErr.message,
            path: resolvedPath,
            transferId: request.transferId
          }))
          return
        }

        // Store handle for later chunks
        this.uploadHandles.set(request.transferId, { handle, sftp })

        // Activate transfer
        this.transferManager.activateTransfer(request.transferId)

        logger('Upload started:', request.transferId, resolvedPath)
        resolve(ok({
          transferId: request.transferId,
          chunkSize: this.config.chunkSize,
          maxConcurrentChunks: 1 // Sequential for now
        }))
      })
    })
  }

  /**
   * Process an upload chunk
   */
  async processUploadChunk(
    request: UploadChunkRequest
  ): Promise<Result<SftpUploadAckResponse, SftpServiceError>> {
    const handleInfo = this.uploadHandles.get(request.transferId)
    if (handleInfo === undefined) {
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
    const offset = transfer.bytesTransferred - request.data.length

    // Write chunk to file
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        resolve(err({
          code: 'SFTP_TIMEOUT',
          message: 'Chunk write timeout',
          transferId: request.transferId
        }))
      }, this.config.timeout)

      handleInfo.sftp.write(
        handleInfo.handle,
        request.data,
        0,
        request.data.length,
        offset,
        (writeErr: Error | null | undefined) => {
          clearTimeout(timeout)

          if (writeErr !== null && writeErr !== undefined) {
            this.cleanupUpload(request.transferId)
            resolve(err({
              code: 'SFTP_CHUNK_ERROR',
              message: writeErr.message,
              transferId: request.transferId
            }))
            return
          }

          // If last chunk, close the file
          if (request.isLast) {
            this.closeUpload(request.transferId)
          }

          resolve(ok({
            transferId: request.transferId,
            chunkIndex: request.chunkIndex,
            bytesReceived: transfer.bytesTransferred
          }))
        }
      )
    })
  }

  /**
   * Complete an upload
   */
  completeUpload(transferId: TransferId): Result<SftpCompleteResponse, SftpServiceError> {
    const result = this.transferManager.completeTransfer(transferId)
    if (!result.ok) {
      return err({
        code: 'SFTP_INVALID_REQUEST',
        message: result.error.message,
        transferId
      })
    }

    this.closeUpload(transferId)
    logger('Upload completed:', transferId)

    return ok(buildCompleteResponse(transferId, 'upload', result.value))
  }

  /**
   * Cancel an upload
   */
  cancelUpload(transferId: TransferId): Result<void, SftpServiceError> {
    this.cleanupUpload(transferId)
    this.transferManager.cancelTransfer(transferId)
    logger('Upload cancelled:', transferId)
    return ok(undefined)
  }

  /**
   * Get transfer progress
   */
  getProgress(transferId: TransferId): Result<SftpProgressResponse, SftpServiceError> {
    const result = this.transferManager.getProgress(transferId)
    if (!result.ok) {
      return err({
        code: 'SFTP_INVALID_REQUEST',
        message: result.error.message,
        transferId
      })
    }

    return ok({
      transferId,
      direction: result.value.direction,
      bytesTransferred: result.value.bytesTransferred,
      totalBytes: result.value.totalBytes,
      percentComplete: result.value.percentComplete,
      bytesPerSecond: result.value.bytesPerSecond,
      estimatedSecondsRemaining: result.value.estimatedSecondsRemaining
    })
  }

  /**
   * Verify that a session owns a transfer.
   *
   * Used by socket handlers to verify ownership before processing
   * chunk/cancel operations. Returns TRANSFER_NOT_FOUND for both
   * missing transfers AND ownership failures to prevent enumeration.
   */
  verifyTransferOwnership(
    transferId: TransferId,
    sessionId: SessionId
  ): Result<ManagedTransfer, TransferError> {
    return this.transferManager.verifyOwnership(transferId, sessionId)
  }

  /**
   * Start a download
   */
  async startDownload(
    request: DownloadStartRequest
  ): Promise<Result<SftpDownloadReadyResponse, SftpServiceError>> {
    // Common setup: enabled check, path validation, session, tilde resolution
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

    const { session, resolvedPath } = setup.value

    // Get file info
    const statResult = await this.sessionManager.stat(session, resolvedPath)
    if (!statResult.ok) {
      return err({
        ...mapSessionError(statResult.error),
        transferId: request.transferId
      })
    }

    // Validate file info, start tracking transfer, and build response
    const fileInfo = statResult.value
    const downloadResult = validateAndStartDownload(
      this.transferManager, this.config, request, resolvedPath, fileInfo
    )
    if (downloadResult.ok) {
      logger('Download started:', request.transferId, resolvedPath)
    }

    return downloadResult
  }

  /**
   * Stream download chunks to client
   *
   * Pipelined reads with a bounded read-ahead (see DownloadPipeline). Must be
   * called after startDownload() succeeds; reads the path that startDownload
   * validated and recorded for the transfer. The transfer's slot stays
   * occupied until the pipeline has stopped, even after a cancel.
   */
  async streamDownloadChunks(
    connectionId: ConnectionId,
    transferId: TransferId,
    fileSize: number,
    callbacks: DownloadStreamCallbacks
  ): Promise<void> {
    const transfer = this.transferManager.getTransfer(transferId)
    const remotePathResult = getDownloadPath(this.transferManager, transferId)
    if (!remotePathResult.ok || transfer === undefined) {
      callbacks.onError(remotePathResult.ok
        ? { code: 'SFTP_INVALID_REQUEST', message: 'Download not started', transferId }
        : remotePathResult.error)
      return
    }
    const remotePath = remotePathResult.value

    const session = this.sessionManager.getSession(connectionId)
    if (session === undefined) {
      callbacks.onError({
        code: 'SFTP_NO_CONNECTION',
        message: 'SFTP session not found',
        transferId
      })
      return
    }

    // Read-ahead counts against the process-wide budget until every read has
    // come back: a read already sent holds its buffer whatever the download
    // does, so downloads are never evicted, only refused room
    const client = this.deps.getSSHClient(connectionId)
    const handle = this.budgets.execOutput.open({
      owner: client === undefined ? undefined : this.budgets.owners.get(client),
      tag: client
    })
    const pipeline = this.createDownloadPipeline(session.sftp, transferId, remotePath, fileSize, {
      callbacks,
      budget: {
        grow: (bytes) => handle.grow(bytes).ok,
        shrink: (bytes) => {
          handle.shrink(bytes)
        }
      }
    })
    this.activeDownloads.set(transferId, pipeline)
    this.transferManager.holdSlot(transferId, transfer.sessionId)
    try {
      await pipeline.run()
    } finally {
      handle.release()
      this.activeDownloads.delete(transferId)
      this.transferManager.releaseSlot(transferId)
    }
  }

  private createDownloadPipeline(
    sftp: SFTPWrapper,
    transferId: TransferId,
    remotePath: string,
    fileSize: number,
    { callbacks, budget }: { callbacks: DownloadStreamCallbacks; budget: ReadAheadBudget }
  ): DownloadPipeline {
    const chunkSize = this.config.chunkSize
    const progress = createProgressReporter(() => this.getProgress(transferId), callbacks.onProgress)
    return new DownloadPipeline({
      sftp,
      transferId,
      remotePath,
      fileSize,
      chunkSize,
      window: computeReadWindow(
        chunkSize,
        SFTP_DEFAULTS.DOWNLOAD_CONCURRENCY,
        SFTP_LIMITS.DOWNLOAD_READ_AHEAD_BYTES
      ),
      budget,
      isActive: () => this.transferManager.isActive(transferId),
      onChunk: async (chunk) => {
        this.transferManager.updateProgress(transferId, chunk.chunkIndex, chunk.data.length)
        await callbacks.onChunk(chunk)
        progress()
      },
      onComplete: () => {
        const completeResult = this.transferManager.completeTransfer(transferId)
        if (completeResult.ok) {
          callbacks.onComplete(buildCompleteResponse(transferId, 'download', completeResult.value))
        }
        logger('Download completed:', transferId)
      },
      onFailure: (failure) => {
        this.transferManager.cancelTransfer(transferId)
        callbacks.onError({
          code: downloadFailureCode(failure.kind),
          message: failure.message,
          path: remotePath,
          transferId
        })
      }
    })
  }

  /**
   * Cancel a download
   */
  cancelDownload(transferId: TransferId): Result<void, SftpServiceError> {
    // The pipeline stops reading and drops buffered chunks; it keeps the
    // transfer's slot until its reads in flight have returned
    this.transferManager.cancelTransfer(transferId)
    this.activeDownloads.get(transferId)?.stop()
    logger('Download cancelled:', transferId)
    return ok(undefined)
  }

  /**
   * Close session for a connection
   */
  closeSession(connectionId: ConnectionId): void {
    this.sessionManager.closeSession(connectionId)
  }

  /**
   * Cancel all transfers for a session
   */
  cancelSessionTransfers(sessionId: SessionId): void {
    this.transferManager.cancelSessionTransfers(sessionId)
  }

  /**
   * Cleanup resources
   */
  cleanup(): void {
    // Close all upload handles
    for (const [transferId] of this.uploadHandles) {
      this.cleanupUpload(transferId)
    }
    // Cancel all downloads
    this.transferManager.clear()
    for (const pipeline of this.activeDownloads.values()) {
      pipeline.stop()
    }
    this.sessionManager.closeAll()
  }

  /**
   * Helper: Close upload file handle
   *
   * Note: cleanupUpload is an alias that can be extended in the future
   * to delete partial files on failure. For now, both methods do the same thing.
   */
  private closeUpload(transferId: TransferId): void {
    const handleInfo = this.uploadHandles.get(transferId)
    if (handleInfo !== undefined) {
      try {
        handleInfo.sftp.close(handleInfo.handle, () => {
          // Ignore close errors
        })
      } catch {
        // Ignore close errors
      }
      this.uploadHandles.delete(transferId)
    }
  }

  /**
   * Helper: Cleanup failed upload (delete partial file)
   *
   * Currently delegates to closeUpload. In the future, this could be extended
   * to also delete the partial file from the remote server.
   */
  private cleanupUpload(transferId: TransferId): void {
    this.closeUpload(transferId)
  }

}

/**
 * Map session error to service error
 */
function mapSessionError(error: SftpSessionError): SftpServiceError {
  switch (error.code) {
    case 'NOT_FOUND':
      return {
        code: 'SFTP_NOT_FOUND',
        message: error.message,
        path: error.path
      }
    case 'PERMISSION_DENIED':
      return {
        code: 'SFTP_PERMISSION_DENIED',
        message: error.message,
        path: error.path
      }
    case 'TIMEOUT':
      return {
        code: 'SFTP_TIMEOUT',
        message: error.message,
        path: error.path
      }
    case 'SESSION_ERROR':
      return {
        code: 'SFTP_SESSION_ERROR',
        message: error.message
      }
    case 'OPERATION_FAILED':
      return {
        code: 'SFTP_SESSION_ERROR',
        message: error.message,
        path: error.path
      }
    case 'BUSY':
      return {
        code: 'SFTP_RATE_LIMITED',
        message: error.message,
        path: error.path
      }
  }
}

/**
 * Create SFTP service
 */
export function createSftpService(
  config: SftpConfig,
  deps: SftpServiceDependencies
): SftpService {
  return new SftpService(config, deps)
}

/** The error code a client sees for a failed download */
function downloadFailureCode(kind: DownloadPipelineFailure['kind']): SftpErrorCode {
  switch (kind) {
    case 'open':
      return 'SFTP_PERMISSION_DENIED'
    case 'busy':
      return 'SFTP_RATE_LIMITED'
    case 'read':
    case 'send':
      return 'SFTP_CHUNK_ERROR'
    default: {
      const unhandled: never = kind
      return unhandled
    }
  }
}
