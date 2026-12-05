// app/services/ssh/late-callback-guard.ts
// Guard for ssh2 callbacks answered later by the browser (keyboard-interactive
// responses). ssh2 must not be called back once its connection has closed:
// the call can throw from a socket listener and end the process.

/**
 * Wrap `callback` so it runs at most once, never once `isConnectionGone()`
 * is true, and never throws. `onDropped` is told why a call was not made.
 */
export function guardLateCallback<T>(
  callback: (value: T) => void,
  isConnectionGone: () => boolean,
  onDropped: (reason: 'repeat' | 'closed' | 'threw') => void
): (value: T) => void {
  let called = false
  return (value: T): void => {
    if (called) {
      onDropped('repeat')
      return
    }
    called = true
    if (isConnectionGone()) {
      onDropped('closed')
      return
    }
    try {
      callback(value)
    } catch {
      onDropped('threw')
    }
  }
}
