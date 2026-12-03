import { classifySshError } from './classify-ssh-error.js'

/**
 * Non-empty, meaningful text for an SSH error, for logs and the session store.
 * SSH2 can emit errors with empty messages but useful codes (e.g., ECONNREFUSED);
 * classifySshError recovers that text. Anything that is not an Error gives
 * 'Unknown SSH error'.
 */
export function normalizeSSHErrorMessage(error: unknown): string {
  return error instanceof Error ? classifySshError(error).message : 'Unknown SSH error'
}
