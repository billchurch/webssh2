// server
// app/validation/index.ts

/**
 * Central barrel export for validation functions.
 *
 * Organized by category:
 * - SSH validation utilities
 * - Credential validation utilities
 * - Environment variable validation
 * - Socket message validation
 * - Config validation
 */

// ============================================================================
// SSH Validation Utilities
// ============================================================================

/**
 * Private key helpers.
 * - validatePrivateKey: Validate private key format
 * - isEncryptedKey: Check if private key is encrypted
 */
export { validatePrivateKey, isEncryptedKey } from './ssh.js'

// ============================================================================
// SSH Target and Credential Parsing
// ============================================================================

/**
 * Parse SSH targets and credentials once, at the entry points, into types
 * only these parsers can make (docs/adr/0013).
 */
export {
  parseSshTarget,
  parseCredentials,
  ValidationError,
  type SshTarget,
  type Credentials,
  type SshLogin
} from './ssh-target.js'

// ============================================================================
// Environment Variable Validation
// ============================================================================

/**
 * Validate and parse environment variables.
 * - isValidEnvKey: Check if environment key is valid
 * - isValidEnvValue: Check if environment value is valid
 * - parseEnvVars: Parse environment variables from string
 */
export { isValidEnvKey, isValidEnvValue, parseEnvVars } from './environment.js'

// ============================================================================
// Socket Message Validation
// ============================================================================

/**
 * Validate Socket.IO message formats and contents.
 */
export {
  validateAuthMessage,
  validateTerminalMessage,
  validateResizeMessage,
  validateExecMessage,
  validateControlMessage,
  type AuthenticateRequest,
  type TerminalConfig,
  type ResizeParams,
  type ExecCommand
} from './socket-messages.js'

// ============================================================================
// Config Validation
// ============================================================================

/**
 * Configuration validation utilities (internal use).
 */
export {
  validateSshHost,
  validateSshPort,
  validateCssColor
} from './config.js'