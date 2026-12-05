import type { PromptPayload, PromptResponsePayload } from './prompt'

// Re-export prompt types for convenience
export type {
  PromptSeverity,
  PromptType,
  PromptButton,
  PromptInput,
  PromptPayload,
  PromptResponsePayload
} from './prompt'

// =============================================================================
// Algorithm Types (mirrored from server for client-side display)
// =============================================================================

/**
 * Set of algorithms for a specific direction (client or server).
 * Mirrors the server-side AlgorithmSet type.
 */
export interface AlgorithmSet {
  kex: string[]
  serverHostKey: string[]
  cipher: string[]
  mac: string[]
  compress: string[]
}

/**
 * Analysis result for a single algorithm category
 */
export interface CategoryAnalysis {
  category: keyof AlgorithmSet
  label: string
  common: string[]
  clientOnly: string[]
  serverOnly: string[]
  hasMatch: boolean
}

/**
 * Complete analysis of algorithm compatibility
 */
export interface AlgorithmAnalysis {
  categories: CategoryAnalysis[]
  hasAnyMismatch: boolean
  suggestedPreset: string | null
  suggestedEnvVars: string[]
}

/**
 * Debug information included with connection errors
 */
export interface ConnectionErrorDebugInfo {
  clientAlgorithms?: AlgorithmSet
  serverAlgorithms?: AlgorithmSet
  analysis?: AlgorithmAnalysis
  errorDetails?: string
}

/**
 * Payload for connection error events.
 * Sent by the server when SSH connection fails.
 */
export interface ConnectionErrorPayload {
  errorType: 'network' | 'dns' | 'timeout' | 'auth' | 'algorithm' | 'unknown'
  title: string
  message: string
  host: string
  port: number
  canRetry: boolean
  debugInfo?: ConnectionErrorDebugInfo
}

/**
 * How the server labels a negotiated set: post-quantum (ML-KEM key
 * exchange), cnsa1 (wholly within the CNSA 1.0 preset) or classical.
 */
export type ConnectionSecurityTag = 'post-quantum' | 'cnsa1' | 'classical'

/**
 * Payload of the opt-in 'connection-info' event (#679): what the SSH
 * session negotiated, sent once after login.
 */
export interface ConnectionInfoPayload {
  kex: string
  serverHostKey: string
  cipher: string
  tag: ConnectionSecurityTag
}

export interface AuthenticationRequest {
  action:
    | 'request_auth'
    | 'auth_result'
    | 'keyboard-interactive'
    | 'reauth'
    | 'dimensions'
  success?: boolean
  message?: string
  prompts?: Array<{ prompt: string; echo: boolean }>
}

export interface PermissionsPayload {
  autoLog?: boolean
  allowReplay?: boolean
  allowReconnect?: boolean
  allowReauth?: boolean
  hostKeyVerification?: {
    enabled: boolean
    clientStoreEnabled: boolean
    unknownKeyAction: string
  }
}

// Client → Server
export interface ClientAuthenticatePayload {
  username?: string
  password?: string
  host?: string
  port?: number
  term?: string
  cols?: number
  rows?: number
  privateKey?: string
  passphrase?: string
}

export interface ClientTerminalPayload {
  cols: number
  rows: number
}

export interface ClientResizePayload {
  cols: number
  rows: number
}

export type ClientControlPayload = 'replayCredentials' | 'reauth'

// SFTP Types (imported from sftp.ts for event typing)
import type {
  SftpListRequest,
  SftpStatRequest,
  SftpMkdirRequest,
  SftpDeleteRequest,
  SftpUploadStartRequest,
  SftpUploadChunkRequest,
  SftpUploadCancelRequest,
  SftpDownloadStartRequest,
  SftpDownloadCancelRequest,
  SftpStatusResponse,
  SftpDirectoryResponse,
  SftpStatResponse,
  SftpOperationResponse,
  SftpUploadReadyResponse,
  SftpUploadAckResponse,
  SftpDownloadReadyResponse,
  SftpDownloadChunkResponse,
  SftpProgressResponse,
  SftpCompleteResponse,
  SftpErrorResponse
} from './sftp'

// Server → Client Socket.IO event maps (can be used with socket.io-client generics)
export interface ServerToClientEvents {
  authentication: (payload: AuthenticationRequest) => void
  permissions: (payload: PermissionsPayload) => void
  getTerminal: () => void
  data: (chunk: string | ArrayBuffer) => void
  ssherror: (message: string) => void
  'connection-error': (payload: ConnectionErrorPayload) => void
  'connection-info': (payload: ConnectionInfoPayload) => void
  updateUI: (payload: {
    element: string
    value: string | { text: string; background?: string }
  }) => void
  // SFTP Events
  'sftp-status': (response: SftpStatusResponse) => void
  'sftp-directory': (response: SftpDirectoryResponse) => void
  'sftp-stat-result': (response: SftpStatResponse) => void
  'sftp-operation-result': (response: SftpOperationResponse) => void
  'sftp-upload-ready': (response: SftpUploadReadyResponse) => void
  'sftp-upload-ack': (response: SftpUploadAckResponse) => void
  'sftp-download-ready': (response: SftpDownloadReadyResponse) => void
  'sftp-download-chunk': (response: SftpDownloadChunkResponse) => void
  'sftp-progress': (response: SftpProgressResponse) => void
  'sftp-complete': (response: SftpCompleteResponse) => void
  'sftp-error': (response: SftpErrorResponse) => void
  // Prompt events
  prompt: (payload: PromptPayload) => void
  // Host key verification events
  'hostkey:verify': (data: {
    host: string
    port: number
    algorithm: string
    key: string
    fingerprint: string
  }) => void
  'hostkey:verified': (data: {
    host: string
    port: number
    algorithm: string
    fingerprint: string
    source: 'server' | 'client'
  }) => void
  'hostkey:mismatch': (data: {
    host: string
    port: number
    algorithm: string
    /** Fingerprint of the presented key (the server sends this name) */
    presentedFingerprint?: string
    /** Older name of presentedFingerprint */
    fingerprint?: string
    storedFingerprint: string
    /** Algorithm of the stored key, when the server reports it */
    storedAlgorithm?: string
    source: 'server' | 'client'
  }) => void
  'hostkey:alert': (data: {
    host: string
    port: number
    algorithm: string
    fingerprint: string
  }) => void
  'hostkey:rejected': (data: { reason: string }) => void
}

export interface ClientToServerEvents {
  authenticate: (payload: ClientAuthenticatePayload) => void
  terminal: (payload: ClientTerminalPayload) => void
  data: (chunk: string) => void
  resize: (payload: ClientResizePayload) => void
  control: (payload: ClientControlPayload) => void
  authentication: (payload: {
    action: 'keyboard-interactive'
    responses: string[]
  }) => void
  // SFTP Events
  'sftp-list': (request: SftpListRequest) => void
  'sftp-stat': (request: SftpStatRequest) => void
  'sftp-mkdir': (request: SftpMkdirRequest) => void
  'sftp-delete': (request: SftpDeleteRequest) => void
  'sftp-upload-start': (request: SftpUploadStartRequest) => void
  'sftp-upload-chunk': (request: SftpUploadChunkRequest) => void
  'sftp-upload-cancel': (request: SftpUploadCancelRequest) => void
  'sftp-download-start': (request: SftpDownloadStartRequest) => void
  'sftp-download-cancel': (request: SftpDownloadCancelRequest) => void
  // Prompt events
  'prompt-response': (response: PromptResponsePayload) => void
  // Host key verification events
  'hostkey:verify-response': (data: {
    action: 'trusted' | 'accept' | 'reject'
  }) => void
}
