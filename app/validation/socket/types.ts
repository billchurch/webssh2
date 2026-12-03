import type { SshLogin } from '../ssh-target.js'

/** A parsed `authenticate` credential payload */
export interface AuthenticateRequest {
  readonly login: SshLogin
  readonly cols?: number
  readonly rows?: number
  readonly forwardAllKeyboardInteractivePrompts?: boolean
}

export interface TerminalConfig {
  term?: string
  rows: number
  cols: number
}

export interface TerminalSettingsUpdate {
  term?: string
  rows?: number
  cols?: number
}

export interface ResizeParams {
  rows: number
  cols: number
}

export interface ExecCommand {
  command: string
  env?: Record<string, string>
  pty?: boolean
  term?: string
  cols?: number
  rows?: number
  timeoutMs?: number
}

export type AuthenticateMessage =
  | { kind: 'credentials'; request: AuthenticateRequest }
  | { kind: 'keyboard-interactive'; responses: string[] }
