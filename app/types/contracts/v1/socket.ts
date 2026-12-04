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
} from './sftp.js'
import type { PromptId } from '../../branded.js'
import type { AlgorithmSet } from '../../../services/ssh/algorithm-capture.js'
import type { AlgorithmAnalysis } from '../../../services/ssh/algorithm-analyzer.js'

// =============================================================================
// Connection Error Types
// =============================================================================

/**
 * Debug information included with connection errors when debug mode is enabled.
 * Contains algorithm negotiation details to help diagnose connection failures.
 */
export interface ConnectionErrorDebugInfo {
  /** Algorithms offered by the WebSSH2 client (ssh2 library) */
  readonly clientAlgorithms?: AlgorithmSet
  /** Algorithms offered by the SSH server */
  readonly serverAlgorithms?: AlgorithmSet
  /** Analysis of algorithm compatibility between client and server */
  readonly analysis?: AlgorithmAnalysis
  /** Detailed error message for debugging */
  readonly errorDetails?: string
}

/**
 * Payload emitted via the 'connection-error' socket event when SSH connection fails.
 * This replaces the previous HTML error page rendering with a client-side modal.
 */
export interface ConnectionErrorPayload {
  /** Category of error for UI presentation and retry logic */
  readonly errorType: 'network' | 'dns' | 'timeout' | 'auth' | 'algorithm' | 'unknown'
  /** Short title for the error (e.g., "Authentication Failed") */
  readonly title: string
  /** User-friendly error message */
  readonly message: string
  /** SSH host that was being connected to */
  readonly host: string
  /** SSH port that was being connected to */
  readonly port: number
  /** Whether the user can retry the connection (shows retry button) */
  readonly canRetry: boolean
  /** Debug information (only included when DEBUG mode is enabled) */
  readonly debugInfo?: ConnectionErrorDebugInfo
}

// =============================================================================
// Connection Info
// =============================================================================

/**
 * How the negotiated set is labelled: `post-quantum` when the key exchange
 * is an ML-KEM method, `cnsa1` when every negotiated algorithm is in the
 * cnsa1 preset, otherwise `classical`.
 */
export type ConnectionSecurityTag = 'post-quantum' | 'cnsa1' | 'classical'

/**
 * Payload of the 'connection-info' event: what the SSH session negotiated.
 * Sent once after a successful SSH login, only when `options.connectionInfo`
 * is enabled (#679).
 */
export interface ConnectionInfoPayload {
  readonly kex: string
  readonly serverHostKey: string
  /** Client-to-server cipher */
  readonly cipher: string
  readonly tag: ConnectionSecurityTag
}

// =============================================================================
// Prompt System Types
// =============================================================================

/**
 * Button configuration for prompts
 */
export interface PromptButton {
  /** Action identifier sent back in response */
  readonly action: string
  /** Display label for the button */
  readonly label: string
  /** Visual style variant */
  readonly variant?: 'primary' | 'secondary' | 'danger'
}

/**
 * Input field configuration for input-type prompts
 */
export interface PromptInput {
  /** Unique identifier for this input field, used as key in response */
  readonly id: string
  /** Display label for the input */
  readonly label: string
  /** Input type determining rendering */
  readonly type: 'text' | 'password' | 'textarea'
  /** Placeholder text */
  readonly placeholder?: string
  /** Pre-filled default value */
  readonly value?: string
  /** Whether this field is required */
  readonly required?: boolean
}

/**
 * Main prompt payload sent from server to client
 */
export interface PromptPayload {
  /** Unique identifier for tracking responses */
  readonly id: PromptId
  /** Type of prompt determining behavior */
  readonly type: 'input' | 'confirm' | 'notice' | 'toast'
  /** Title displayed at top of prompt */
  readonly title: string
  /** Main message content */
  readonly message?: string
  /** Button configurations */
  readonly buttons?: readonly PromptButton[]
  /** Input field configurations (only for type: 'input') */
  readonly inputs?: readonly PromptInput[]
  /** Severity level for styling */
  readonly severity?: 'info' | 'warning' | 'error' | 'success'
  /** Icon name from allowed list */
  readonly icon?: string
  /** Whether to auto-focus the prompt */
  readonly autoFocus?: boolean
  /** Auto-dismiss timeout in milliseconds */
  readonly timeout?: number
  /** Allow clicking backdrop to close */
  readonly closeOnBackdrop?: boolean
}

/**
 * Response payload sent from client to server
 */
export interface PromptResponsePayload {
  /** Matches the prompt ID */
  readonly id: PromptId
  /** Action taken: button action, 'dismissed', or 'timeout' */
  readonly action: string
  /** Input values keyed by input key (only for type: 'input') */
  readonly inputs?: Readonly<Record<string, string>>
}

/**
 * Acknowledgement for prompt delivery
 */
export interface PromptAck {
  /** Confirmation that prompt was received */
  readonly received: true
}

// Client → Server: credential authentication
export interface AuthCredentials {
  username: string
  host: string
  port: number
  password?: string
  privateKey?: string
  passphrase?: string
  term?: string
  cols?: number
  rows?: number
  /**
   * When true, all keyboard-interactive prompts are forwarded to the client,
   * bypassing auto-answer logic for password prompts in the first round.
   * Useful for authentication flows that require explicit user interaction.
   */
  forwardAllKeyboardInteractivePrompts?: boolean
}

// Client → Server: terminal settings update
export interface TerminalSettings {
  term?: string
  cols?: number
  rows?: number
  cwd?: string
  env?: Record<string, string>
}

// Client → Server: exec request. The server runs `command` on the existing
// SSH connection and streams stdout/stderr back on the `data` event; any other
// fields in the payload are ignored.
export interface ExecRequestPayload {
  command: string
}

// Client → Server events
export interface ClientToServerEvents {
  // Send user keystrokes to remote
  data: (chunk: string) => void
  // Terminal resize
  resize: (size: { cols: number; rows: number }) => void
  // Terminal/term settings (optional update)
  terminal: (settings: TerminalSettings) => void
  // Control actions currently supported by server: 'replayCredentials' | 'reauth'
  control: (msg: 'replayCredentials' | 'reauth') => void
  // Interactive authentication
  authenticate: (creds: AuthCredentials) => void
  // Single-command execution
  exec: (payload: ExecRequestPayload) => void
  // SFTP operations
  'sftp-list': (request: SftpListRequest) => void
  'sftp-stat': (request: SftpStatRequest) => void
  'sftp-mkdir': (request: SftpMkdirRequest) => void
  'sftp-delete': (request: SftpDeleteRequest) => void
  'sftp-upload-start': (request: SftpUploadStartRequest) => void
  'sftp-upload-chunk': (request: SftpUploadChunkRequest) => void
  'sftp-upload-cancel': (request: SftpUploadCancelRequest) => void
  'sftp-download-start': (request: SftpDownloadStartRequest) => void
  'sftp-download-cancel': (request: SftpDownloadCancelRequest) => void
  // Prompt system
  'prompt-response': (response: PromptResponsePayload) => void
}

// Server → Client: authentication protocol messages
export type AuthenticationEvent =
  | { action: 'request_auth' }
  | { action: 'auth_result'; success: boolean; message?: string }
  | {
      action: 'keyboard-interactive'
      name?: string
      instructions?: string
      prompts?: Array<{ prompt: string; echo: boolean }>
    }
  | { action: 'reauth' }

// Server → Client events
export interface ServerToClientEvents {
  // Stream data
  data: (chunk: string | Buffer) => void
  // Auth flow
  authentication: (payload: AuthenticationEvent) => void
  authFailure: (payload: { error: string; method: string }) => void
  // Connection error (replaces HTML error pages)
  'connection-error': (payload: ConnectionErrorPayload) => void
  // Permissions - hostKeyVerification sent pre-auth, remaining fields post-auth
  permissions: (p: {
    autoLog?: boolean
    allowReplay?: boolean
    allowReconnect?: boolean
    allowReauth?: boolean
    hostKeyVerification?: {
      enabled: boolean
      clientStoreEnabled: boolean
      unknownKeyAction: 'prompt' | 'alert' | 'reject'
    }
  }) => void
  // UI updates (element + value)
  updateUI: (payload: { element: string; value: unknown }) => void
  // Request client to open terminal
  getTerminal: (open: boolean) => void
  // Error channels
  ssherror: (message: string) => void
  error?: (message: string) => void
  // SFTP responses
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
  // Negotiated algorithms, after login (only with options.connectionInfo)
  'connection-info': (payload: ConnectionInfoPayload) => void
  // Prompt system (with optional ack callback for delivery confirmation)
  prompt: (payload: PromptPayload, ack?: (response: PromptAck) => void) => void
}

export interface InterServerEvents {}

export interface SocketData {
  sessionId?: string
}
