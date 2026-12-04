// app/socket/adapters/replay-credential.ts
// What credential replay may type into the current connection's shell

import type { CredentialSource } from '../../middleware/auth-processor.js'
import type { SSH2Stream } from './service-socket-shared.js'

/**
 * The replay state of one connection. Replay types a password into the
 * shell, so only a password the client supplied for this login is kept.
 * Server-configured credentials (`user.*`, including those the SSO
 * middleware fills in) are recorded without their password, so replay can
 * refuse them by name. Each value names the connection it belongs to and
 * is never carried over to a later login on the same socket.
 */
export type ReplayCredential =
  | { readonly kind: 'password'; readonly connectionId: string; readonly password: string }
  | { readonly kind: 'server-credentials'; readonly connectionId: string }

export interface ReplayCredentialInput {
  readonly allowReplay: boolean
  readonly source: CredentialSource
  readonly password: string | undefined
  readonly connectionId: string
}

/**
 * Build the replay state for a login that just connected.
 * Pure function - no side effects
 *
 * @returns null when replay is off or the login carried no password
 */
export function buildReplayCredential(input: ReplayCredentialInput): ReplayCredential | null {
  if (!input.allowReplay || input.password === undefined) {
    return null
  }

  switch (input.source) {
    case 'config':
      return { kind: 'server-credentials', connectionId: input.connectionId }
    case 'client':
      return { kind: 'password', connectionId: input.connectionId, password: input.password }
    default: {
      const unhandled: never = input.source
      return unhandled
    }
  }
}

/** Whether the permissions sent to the client should offer replay */
export function isReplayOffered(replay: ReplayCredential | null): boolean {
  return replay !== null && replay.kind === 'password'
}

export interface ReplayState {
  readonly replayCredential: ReplayCredential | null
  readonly connectionId: string | null
  readonly shellStream: SSH2Stream | null
  readonly shellConnectionId: string | null
}

export type ReplayDecision =
  | { readonly kind: 'send'; readonly password: string; readonly stream: SSH2Stream }
  | { readonly kind: 'refuse-server-credentials' }
  | { readonly kind: 'no-password' }
  | { readonly kind: 'no-shell' }

/**
 * Decide what a replay request may do. The password must belong to the
 * current connection, and the shell must be that connection's shell.
 * Pure function - no side effects
 */
export function resolveReplay(state: ReplayState): ReplayDecision {
  const { replayCredential, connectionId } = state
  if (replayCredential === null || connectionId === null || replayCredential.connectionId !== connectionId) {
    return { kind: 'no-password' }
  }

  if (replayCredential.kind === 'server-credentials') {
    return { kind: 'refuse-server-credentials' }
  }

  if (state.shellStream === null || state.shellConnectionId !== connectionId) {
    return { kind: 'no-shell' }
  }

  return { kind: 'send', password: replayCredential.password, stream: state.shellStream }
}
