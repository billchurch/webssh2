/**
 * SFTP Socket Adapter
 *
 * Handles SFTP socket events by bridging between Socket.IO messages
 * and the SFTP service layer.
 *
 * @module socket/adapters/service-socket-sftp
 */

import { budgetOwnerOf, type AdapterContext } from './service-socket-shared.js'
import {
  type ConnectionId,
  type SessionId,
  type TransferId,
  createConnectionId,
  createSessionId,
  generateTransferId
} from '../../types/branded.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import {
  validateSftpListRequest,
  validateSftpStatRequest,
  validateSftpMkdirRequest,
  validateSftpDeleteRequest,
  validateSftpUploadStartRequest,
  validateSftpUploadChunkRequest,
  validateSftpUploadCancelRequest,
  validateSftpDownloadStartRequest,
  validateSftpDownloadCancelRequest
} from '../../validation/socket/sftp.js'
import type { SftpDirectoryResponse, SftpOperation } from '../../types/contracts/v1/sftp.js'
import { emitSocketLog } from '../../logging/socket-logger.js'
import { admitSocketOutput, noteSocketOutput } from './socket-output-budget.js'
import { admitExec, resolveSocketBudgetLimits } from '../socket-budget.js'
import { SFTP_DEFAULTS } from '../../constants/sftp.js'

/** What a listing reply weighs as JSON besides its names and paths, per entry */
const LISTING_BYTES_PER_ENTRY = 256

/** Rough size of a listing reply: names and paths plus a fixed cost per entry */
function estimateListingBytes(listing: SftpDirectoryResponse): number {
  let bytes = 0
  for (const entry of listing.entries) {
    bytes += entry.name.length + entry.path.length + LISTING_BYTES_PER_ENTRY
  }
  return bytes
}

const SFTP_OPERATION_LIMIT_MESSAGE = 'Too many SFTP requests running on this connection'
import {
  createOutputDrainWaiter,
  type OutputConn,
  type OutputDrainWaiter
} from './socket-output-flow.js'
import type { FileService } from '../../services/sftp/file-service.js'
import type {
  SftpServiceError,
  DownloadStreamCallbacks
} from '../../services/sftp/sftp-service.js'

/**
 * SFTP Socket Adapter
 *
 * Responsible for:
 * - Validating incoming SFTP socket messages
 * - Converting between socket messages and service calls
 * - Emitting appropriate responses/errors back to client
 * - Logging SFTP operations
 */
export class ServiceSocketSftp {
  private readonly activeDownloadControllers = new Map<TransferId, OutputDrainWaiter>()

  private activeOperations = 0
  private readonly maxOperations: number

  constructor(private readonly context: AdapterContext) {
    this.maxOperations =
      context.config.ssh.sftp?.maxConcurrentOperations ?? SFTP_DEFAULTS.MAX_CONCURRENT_OPERATIONS
  }

  /** Handle sftp-list, within the socket's operation limit */
  handleList(data: unknown): Promise<void> {
    return this.limited('list', () => this.runList(data))
  }

  /** Handle sftp-stat, within the socket's operation limit */
  handleStat(data: unknown): Promise<void> {
    return this.limited('stat', () => this.runStat(data))
  }

  /** Handle sftp-mkdir, within the socket's operation limit */
  handleMkdir(data: unknown): Promise<void> {
    return this.limited('mkdir', () => this.runMkdir(data))
  }

  /** Handle sftp-delete, within the socket's operation limit */
  handleDelete(data: unknown): Promise<void> {
    return this.limited('delete', () => this.runDelete(data))
  }

  /** Handle sftp-upload-start, within the socket's operation limit */
  handleUploadStart(data: unknown): Promise<void> {
    return this.limited('upload', () => this.runUploadStart(data))
  }

  /** Handle sftp-upload-chunk, within the socket's operation limit */
  handleUploadChunk(data: unknown): Promise<void> {
    return this.limited('upload', () => this.runUploadChunk(data))
  }

  /** Handle sftp-download-start, within the socket's operation limit */
  handleDownloadStart(data: unknown): Promise<void> {
    return this.limited('download', () => this.runDownloadStart(data))
  }

  /**
   * Run one SFTP request within the socket's limit on requests running at
   * once; past it the request is refused. Each running request can hold a
   * server reply (a listing, a shell-backend command's output), so this
   * bounds what one socket can make the gateway hold.
   */
  private async limited(operation: SftpOperation, run: () => Promise<void>): Promise<void> {
    const slot = admitExec(this.activeOperations, this.maxOperations)
    if (!slot.ok) {
      this.refuseOperation(operation, slot.error.active)
      return
    }
    this.activeOperations = slot.value
    try {
      await run()
    } finally {
      this.activeOperations -= 1
    }
  }

  private refuseOperation(operation: SftpOperation, active: number): void {
    this.context.socket.emit(SOCKET_EVENTS.SFTP_ERROR, {
      operation,
      code: 'SFTP_RATE_LIMITED' as const,
      message: SFTP_OPERATION_LIMIT_MESSAGE
    })
    emitSocketLog(this.context, 'warn', 'socket_limit', 'SFTP request refused: too many running', {
      status: 'failure',
      subsystem: 'sftp',
      reason: SFTP_OPERATION_LIMIT_MESSAGE,
      data: { limit: 'sftp_concurrency', operation, active, max: this.maxOperations }
    })
  }

  /**
   * Handle sftp-list event
   */
  private async runList(data: unknown): Promise<void> {
    const startTime = Date.now()

    if (!this.ensureSftpEnabled()) {
      return
    }

    const validation = validateSftpListRequest(data)
    if (!validation.ok) {
      this.emitValidationError('list', validation.error.message)
      return
    }

    const request = validation.value
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('list')
      return
    }

    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('list')
      return
    }

    const result = await sftp.listDirectory(
      ids.connectionId,
      ids.sessionId,
      request.path,
      request.showHidden ?? false
    )

    if (result.ok) {
      this.sendListing(result.value, request.path, startTime)
    } else {
      this.emitSftpError('list', result.error)
      this.logSftpOperation('list', 'failure', Date.now() - startTime, {
        path: request.path,
        error: result.error.code
      })
    }
  }

  /**
   * Handle sftp-stat event
   */
  private async runStat(data: unknown): Promise<void> {
    const startTime = Date.now()

    if (!this.ensureSftpEnabled()) {
      return
    }

    const validation = validateSftpStatRequest(data)
    if (!validation.ok) {
      this.emitValidationError('stat', validation.error.message)
      return
    }

    const request = validation.value
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('stat')
      return
    }

    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('stat')
      return
    }

    const result = await sftp.stat(ids.connectionId, ids.sessionId, request.path)

    if (result.ok) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_STAT_RESULT, result.value)
      this.logSftpOperation('stat', 'success', Date.now() - startTime, { path: request.path })
    } else {
      this.emitSftpError('stat', result.error)
      this.logSftpOperation('stat', 'failure', Date.now() - startTime, {
        path: request.path,
        error: result.error.code
      })
    }
  }

  /**
   * Handle sftp-mkdir event
   */
  private async runMkdir(data: unknown): Promise<void> {
    const startTime = Date.now()

    if (!this.ensureSftpEnabled()) {
      return
    }

    const validation = validateSftpMkdirRequest(data)
    if (!validation.ok) {
      this.emitValidationError('mkdir', validation.error.message)
      return
    }

    const request = validation.value
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('mkdir')
      return
    }

    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('mkdir')
      return
    }

    const result = await sftp.mkdir(ids.connectionId, ids.sessionId, request.path, request.mode)

    if (result.ok) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_OPERATION_RESULT, result.value)
      this.logSftpOperation('mkdir', 'success', Date.now() - startTime, { path: request.path })
    } else {
      this.emitSftpError('mkdir', result.error)
      this.logSftpOperation('mkdir', 'failure', Date.now() - startTime, {
        path: request.path,
        error: result.error.code
      })
    }
  }

  /**
   * Handle sftp-delete event
   */
  private async runDelete(data: unknown): Promise<void> {
    const startTime = Date.now()

    if (!this.ensureSftpEnabled()) {
      return
    }

    const validation = validateSftpDeleteRequest(data)
    if (!validation.ok) {
      this.emitValidationError('delete', validation.error.message)
      return
    }

    const request = validation.value
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('delete')
      return
    }

    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('delete')
      return
    }

    const result = await sftp.delete(
      ids.connectionId,
      ids.sessionId,
      request.path,
      request.recursive ?? false
    )

    if (result.ok) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_OPERATION_RESULT, result.value)
      this.logSftpOperation('delete', 'success', Date.now() - startTime, { path: request.path })
    } else {
      this.emitSftpError('delete', result.error)
      this.logSftpOperation('delete', 'failure', Date.now() - startTime, {
        path: request.path,
        error: result.error.code
      })
    }
  }

  /**
   * Handle sftp-upload-start event
   *
   * Server generates the transferId and returns it in the response.
   * This ensures proper ownership tracking and prevents authorization bypass.
   */
  private async runUploadStart(data: unknown): Promise<void> {
    const startTime = Date.now()

    if (!this.ensureSftpEnabled()) {
      return
    }

    // Get configured max file size for validation
    const maxFileSize = this.context.config.ssh.sftp?.maxFileSize
    const validation = validateSftpUploadStartRequest(data, { maxFileSize })
    if (!validation.ok) {
      this.emitValidationError('upload', validation.error.message)
      return
    }

    const request = validation.value
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('upload')
      return
    }

    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('upload')
      return
    }

    // SERVER generates the transferId (security: prevents authorization bypass)
    const transferId = generateTransferId()

    // Build upload request, conditionally adding optional fields
    const uploadRequest: Parameters<typeof sftp.startUpload>[0] = {
      transferId,
      sessionId: ids.sessionId,
      connectionId: ids.connectionId,
      remotePath: request.remotePath,
      fileName: request.fileName,
      fileSize: request.fileSize
    }

    if (request.mimeType !== undefined) {
      (uploadRequest as { mimeType?: string }).mimeType = request.mimeType
    }

    if (request.overwrite !== undefined) {
      (uploadRequest as { overwrite?: boolean }).overwrite = request.overwrite
    }

    const result = await sftp.startUpload(uploadRequest)

    if (result.ok) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_UPLOAD_READY, result.value)
      this.logSftpOperation('upload_start', 'success', Date.now() - startTime, {
        transferId,
        fileName: request.fileName,
        fileSize: request.fileSize
      })
    } else {
      this.emitSftpError('upload', result.error)
      this.logSftpOperation('upload_start', 'failure', Date.now() - startTime, {
        transferId,
        error: result.error.code
      })
    }
  }

  /**
   * Handle sftp-upload-chunk event
   *
   * SECURITY: Verifies that the requesting session owns the transfer
   * before processing the chunk to prevent authorization bypass attacks.
   */
  private async runUploadChunk(data: unknown): Promise<void> {
    const validation = validateSftpUploadChunkRequest(data)
    if (!validation.ok) {
      this.emitValidationError('upload', validation.error.message)
      return
    }

    const request = validation.value
    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('upload', request.transferId)
      return
    }

    // Get session IDs for ownership verification
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('upload', request.transferId)
      return
    }

    // SECURITY: Verify ownership before processing chunk
    const ownershipResult = sftp.verifyTransferOwnership(request.transferId, ids.sessionId)
    if (!ownershipResult.ok) {
      // Log authorization rejection for security audit
      this.logAuthorizationRejection('upload_chunk', request.transferId, ids.sessionId)
      // Return vague "not found" error to prevent enumeration
      this.emitSftpError('upload', {
        code: 'SFTP_NOT_FOUND',
        message: 'Transfer not found',
        transferId: request.transferId
      })
      return
    }

    // Decode base64 data
    const dataBuffer = Buffer.from(request.data, 'base64')

    const result = await this.writeUploadChunk(sftp, { ...request, data: dataBuffer })
    if (result === null) {
      return
    }

    if (result.ok) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_UPLOAD_ACK, result.value)

      // If this was the last chunk, send completion
      if (request.isLast) {
        const completeResult = sftp.completeUpload(request.transferId)
        if (completeResult.ok) {
          this.context.socket.emit(SOCKET_EVENTS.SFTP_COMPLETE, completeResult.value)
          this.logSftpOperation('upload_complete', 'success', completeResult.value.durationMs, {
            transferId: request.transferId,
            bytesTransferred: completeResult.value.bytesTransferred
          })
        }
      }
    } else {
      this.emitSftpError('upload', result.error)
    }
  }

  /**
   * Handle sftp-upload-cancel event
   *
   * SECURITY: Verifies that the requesting session owns the transfer
   * before cancelling to prevent unauthorized cancellation attacks.
   */
  handleUploadCancel(data: unknown): void {
    const validation = validateSftpUploadCancelRequest(data)
    if (!validation.ok) {
      this.emitValidationError('upload', validation.error.message)
      return
    }

    const request = validation.value
    const sftp = this.getSftpService()
    if (sftp === undefined) {
      return
    }

    // Get session IDs for ownership verification
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      return // No session, nothing to cancel
    }

    // SECURITY: Verify ownership before cancelling
    const ownershipResult = sftp.verifyTransferOwnership(request.transferId, ids.sessionId)
    if (!ownershipResult.ok) {
      // Log authorization rejection for security audit
      this.logAuthorizationRejection('upload_cancel', request.transferId, ids.sessionId)
      // Silent return - don't reveal transfer existence to potential attacker
      return
    }

    sftp.cancelUpload(request.transferId)
    this.logSftpOperation('upload_cancel', 'success', 0, { transferId: request.transferId })
  }

  /**
   * Handle sftp-download-start event
   *
   * Server generates the transferId and returns it in the response.
   * This ensures proper ownership tracking and prevents authorization bypass.
   */
  private async runDownloadStart(data: unknown): Promise<void> {
    const startTime = Date.now()

    if (!this.ensureSftpEnabled()) {
      return
    }

    const validation = validateSftpDownloadStartRequest(data)
    if (!validation.ok) {
      this.emitValidationError('download', validation.error.message)
      return
    }

    const request = validation.value
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      this.emitNoConnectionError('download')
      return
    }

    const sftp = this.getSftpService()
    if (sftp === undefined) {
      this.emitNotEnabledError('download')
      return
    }

    // SERVER generates the transferId (security: prevents authorization bypass)
    const transferId = generateTransferId()

    const result = await sftp.startDownload({
      transferId,
      sessionId: ids.sessionId,
      connectionId: ids.connectionId,
      remotePath: request.remotePath
    })

    if (result.ok) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_DOWNLOAD_READY, result.value)
      this.logSftpOperation('download_start', 'success', Date.now() - startTime, {
        transferId,
        fileName: result.value.fileName,
        fileSize: result.value.fileSize
      })

      // Stream download chunks, waiting on the socket's queued output on
      // every transport (a long-polling client that stops polling stops it)
      const bpController = createOutputDrainWaiter(
        this.getOutputConn,
        resolveSocketBudgetLimits(this.context.config),
        () => this.context.state.socketClosed
      )
      this.activeDownloadControllers.set(transferId, bpController)

      const downloadCallbacks: DownloadStreamCallbacks = {
        onChunk: async (chunk) => {
          this.context.socket.emit(SOCKET_EVENTS.SFTP_DOWNLOAD_CHUNK, chunk)
          noteSocketOutput(this.context)
          await bpController.wait()
        },
        onProgress: (progress) => {
          this.context.socket.emit(SOCKET_EVENTS.SFTP_PROGRESS, progress)
        },
        onComplete: (complete) => {
          this.activeDownloadControllers.delete(transferId)
          bpController.destroy()
          this.context.socket.emit(SOCKET_EVENTS.SFTP_COMPLETE, complete)
          this.logSftpOperation('download_complete', 'success', complete.durationMs, {
            transferId,
            bytesTransferred: complete.bytesTransferred
          })
        },
        onError: (error) => {
          this.activeDownloadControllers.delete(transferId)
          bpController.destroy()
          this.emitSftpError('download', error)
          this.logSftpOperation('download_chunk', 'failure', 0, {
            transferId,
            error: error.code
          })
        }
      }

      // Start streaming in the background (don't await - fire and forget)
      // The streaming will emit events as chunks are read
      sftp.streamDownloadChunks(
        ids.connectionId,
        transferId,
        result.value.fileSize,
        downloadCallbacks
      ).catch((error: unknown) => {
        // The stream normally reports failures through onError; this covers a rejection
        this.context.debug('Download stream failed:', error)
        downloadCallbacks.onError({
          code: 'SFTP_CHUNK_ERROR',
          message: 'Download failed',
          transferId
        })
      })
    } else {
      this.emitSftpError('download', result.error)
      this.logSftpOperation('download_start', 'failure', Date.now() - startTime, {
        transferId,
        error: result.error.code
      })
    }
  }

  /**
   * Handle sftp-download-cancel event
   *
   * SECURITY: Verifies that the requesting session owns the transfer
   * before cancelling to prevent unauthorized cancellation attacks.
   */
  handleDownloadCancel(data: unknown): void {
    const validation = validateSftpDownloadCancelRequest(data)
    if (!validation.ok) {
      this.emitValidationError('download', validation.error.message)
      return
    }

    const request = validation.value
    const sftp = this.getSftpService()
    if (sftp === undefined) {
      return
    }

    // Get session IDs for ownership verification
    const ids = this.getConnectionAndSessionIds()
    if (ids === null) {
      return // No session, nothing to cancel
    }

    // SECURITY: Verify ownership before cancelling
    const ownershipResult = sftp.verifyTransferOwnership(request.transferId, ids.sessionId)
    if (!ownershipResult.ok) {
      // Log authorization rejection for security audit
      this.logAuthorizationRejection('download_cancel', request.transferId, ids.sessionId)
      // Silent return - don't reveal transfer existence to potential attacker
      return
    }

    // Destroy backpressure controller to unblock any pending drain wait
    const bpController = this.activeDownloadControllers.get(request.transferId)
    if (bpController !== undefined) {
      this.activeDownloadControllers.delete(request.transferId)
      bpController.destroy()
    }

    sftp.cancelDownload(request.transferId)
    this.logSftpOperation('download_cancel', 'success', 0, { transferId: request.transferId })
  }

  /**
   * Cleanup on disconnect
   */
  handleDisconnect(): void {
    const ids = this.getConnectionAndSessionIds()
    const sftp = this.getSftpService()

    // Release any download waiting on socket drain: the socket is gone, and
    // the stream stops once its transfer is cancelled below
    for (const bpController of this.activeDownloadControllers.values()) {
      bpController.destroy()
    }
    this.activeDownloadControllers.clear()

    if (sftp !== undefined && ids !== null) {
      sftp.closeSession(ids.connectionId)
      sftp.cancelSessionTransfers(ids.sessionId)
    }
  }

  // ============================================================================
  // Private Helpers
  // ============================================================================

  private readonly getOutputConn = (): OutputConn | null => {
    const conn: unknown = Reflect.get(this.context.socket, 'conn')
    if (typeof conn !== 'object' || conn === null) {
      return null
    }
    return conn as OutputConn
  }

  /**
   * A chunk waits in the gateway until the server acknowledges it, so it
   * counts as queued input: a server that never acknowledges cannot make
   * many sockets' chunks pile up past the process-wide budget. Null when
   * the chunk was refused for the budget (the client has been told).
   */
  private async writeUploadChunk(
    sftp: FileService,
    chunk: Parameters<FileService['processUploadChunk']>[0]
  ): Promise<Awaited<ReturnType<FileService['processUploadChunk']>> | null> {
    const hold = this.context.services.budgets.queuedInput.open({ owner: budgetOwnerOf(this.context) })
    try {
      if (!hold.grow(chunk.data.length).ok) {
        this.emitSftpError('upload', {
          code: 'SFTP_RATE_LIMITED',
          message: 'Server busy: upload limit reached',
          transferId: chunk.transferId
        })
        return null
      }
      return await sftp.processUploadChunk(chunk)
    } finally {
      hold.release()
    }
  }

  /** A listing is queued in one piece: it needs room in the output budget */
  private sendListing(listing: SftpDirectoryResponse, path: string, startTime: number): void {
    if (!admitSocketOutput(this.context, estimateListingBytes(listing))) {
      this.emitSftpError('list', { code: 'SFTP_RATE_LIMITED', message: 'Server busy: output limit reached' })
      return
    }
    this.context.socket.emit(SOCKET_EVENTS.SFTP_DIRECTORY, listing)
    noteSocketOutput(this.context)
    this.logSftpOperation('list', 'success', Date.now() - startTime, { path })
  }

  private getSftpService(): FileService | undefined {
    return this.context.services.sftp
  }

  private ensureSftpEnabled(): boolean {
    const sftp = this.getSftpService()
    const isEnabled = sftp?.isEnabled() ?? false
    if (!isEnabled) {
      this.context.socket.emit(SOCKET_EVENTS.SFTP_ERROR, {
        operation: 'list' as const,
        code: 'SFTP_NOT_ENABLED' as const,
        message: 'SFTP is not enabled'
      })
      return false
    }
    return true
  }

  private getConnectionAndSessionIds(): {
    connectionId: ConnectionId
    sessionId: SessionId
  } | null {
    const { connectionId, sessionId } = this.context.state
    if (connectionId === null || sessionId === null) {
      return null
    }
    return {
      connectionId: createConnectionId(connectionId),
      sessionId: createSessionId(sessionId)
    }
  }

  private emitValidationError(operation: string, message: string): void {
    this.context.socket.emit(SOCKET_EVENTS.SFTP_ERROR, {
      operation: operation as SftpOperation,
      code: 'SFTP_INVALID_REQUEST' as const,
      message
    })
  }

  private emitNoConnectionError(operation: string, transferId?: TransferId): void {
    const response: {
      operation: SftpOperation
      code: 'SFTP_NO_CONNECTION'
      message: string
      transferId?: TransferId
    } = {
      operation: operation as SftpOperation,
      code: 'SFTP_NO_CONNECTION',
      message: 'No SSH connection established'
    }

    if (transferId !== undefined) {
      response.transferId = transferId
    }

    this.context.socket.emit(SOCKET_EVENTS.SFTP_ERROR, response)
  }

  private emitNotEnabledError(operation: string, transferId?: TransferId): void {
    const response: {
      operation: SftpOperation
      code: 'SFTP_NOT_ENABLED'
      message: string
      transferId?: TransferId
    } = {
      operation: operation as SftpOperation,
      code: 'SFTP_NOT_ENABLED',
      message: 'SFTP is not enabled'
    }

    if (transferId !== undefined) {
      response.transferId = transferId
    }

    this.context.socket.emit(SOCKET_EVENTS.SFTP_ERROR, response)
  }

  private emitSftpError(operation: string, error: SftpServiceError): void {
    const response: {
      operation: SftpOperation
      code: SftpServiceError['code']
      message: string
      path?: string
      transferId?: TransferId
      fileName?: string
    } = {
      operation: operation as SftpOperation,
      code: error.code,
      message: error.message
    }

    if (error.path !== undefined) {
      response.path = error.path
    }

    if (error.transferId !== undefined) {
      response.transferId = error.transferId
    }

    if (error.fileName !== undefined) {
      response.fileName = error.fileName
    }

    this.context.socket.emit(SOCKET_EVENTS.SFTP_ERROR, response)
  }

  private logSftpOperation(
    operation: SftpLogOperation,
    status: 'success' | 'failure',
    durationMs: number,
    data: Record<string, unknown>
  ): void {
    const level = status === 'success' ? 'info' : 'warn'
    const message = status === 'success' ? `SFTP ${operation} succeeded` : `SFTP ${operation} failed`

    const eventName = getSftpLogEventName(operation)

    emitSocketLog(this.context, level, eventName, message, {
      status,
      subsystem: 'sftp',
      durationMs,
      data
    })
  }

  /**
   * Log an authorization rejection for security audit.
   *
   * Called when a session attempts to access a transfer it does not own.
   * Uses 'policy_block' event type with SFTP-specific data.
   */
  private logAuthorizationRejection(
    operation: string,
    transferId: TransferId,
    requestingSessionId: SessionId
  ): void {
    const clientIp = this.context.state.clientIp ?? 'unknown'
    const timestamp = new Date().toISOString()

    emitSocketLog(this.context, 'warn', 'policy_block',
      `SFTP ${operation} authorization rejected`, {
        status: 'failure',
        subsystem: 'sftp',
        data: {
          operation,
          transferId,
          requestingSessionId,
          clientIp,
          timestamp,
          reason: 'ownership_verification_failed'
        }
      })
  }
}

/**
 * SFTP operation names for logging
 */
type SftpLogOperation =
  | 'list'
  | 'stat'
  | 'mkdir'
  | 'delete'
  | 'upload_start'
  | 'upload_chunk'
  | 'upload_complete'
  | 'upload_cancel'
  | 'download_start'
  | 'download_chunk'
  | 'download_complete'
  | 'download_cancel'

/**
 * Get log event name for an SFTP operation
 * Uses switch for type safety and to avoid object injection warnings
 */
function getSftpLogEventName(operation: SftpLogOperation): 'sftp_list' | 'sftp_stat' | 'sftp_mkdir' | 'sftp_delete' | 'sftp_upload_start' | 'sftp_upload_chunk' | 'sftp_upload_complete' | 'sftp_upload_cancel' | 'sftp_download_start' | 'sftp_download_chunk' | 'sftp_download_complete' | 'sftp_download_cancel' {
  switch (operation) {
    case 'list': return 'sftp_list'
    case 'stat': return 'sftp_stat'
    case 'mkdir': return 'sftp_mkdir'
    case 'delete': return 'sftp_delete'
    case 'upload_start': return 'sftp_upload_start'
    case 'upload_chunk': return 'sftp_upload_chunk'
    case 'upload_complete': return 'sftp_upload_complete'
    case 'upload_cancel': return 'sftp_upload_cancel'
    case 'download_start': return 'sftp_download_start'
    case 'download_chunk': return 'sftp_download_chunk'
    case 'download_complete': return 'sftp_download_complete'
    case 'download_cancel': return 'sftp_download_cancel'
  }
}
