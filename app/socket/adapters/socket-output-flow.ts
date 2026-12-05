/**
 * Output flow control for one Socket.IO connection: pauses a source stream
 * while the socket has too much queued for the browser, on any transport,
 * and lets exec wait until queued output has drained.
 *
 * The decisions are in `../socket-budget.ts`; this module does the I/O
 * (reading `socket.conn`, timers, drain listeners, pausing the stream).
 *
 * @module socket/adapters/socket-output-flow
 */

import {
  measureQueuedOutputBytes,
  decideOutputFlow,
  isOutputDrained,
  type SocketBudgetLimits
} from '../socket-budget.js'

const RECHECK_MS = 50

/** The part of an Engine.IO connection that flow control uses */
export interface OutputConn {
  once(event: 'drain', listener: () => void): unknown
  removeListener(event: 'drain', listener: () => void): unknown
}

/** A source that can be paused (an SSH channel or telnet shell stream) */
export interface PausableSource {
  pause(): unknown
  resume(): unknown
}

export interface OutputFlowController {
  /** Call after each emit to the socket; pauses the source when the queue is full */
  afterEmit(): void
  /** True while paused for queued output */
  isPaused(): boolean
  /** Stop listening; leaves the source as it is */
  destroy(): void
}

export interface OutputFlowOptions {
  readonly getConn: () => OutputConn | null | undefined
  readonly source: PausableSource
  readonly limits: Pick<SocketBudgetLimits, 'outputHighWaterMark' | 'outputLowWaterMark'>
  /** Whether something else (a rate limit) also holds the source paused */
  readonly isHeldElsewhere?: () => boolean
  readonly debug?: (...args: unknown[]) => void
}

/**
 * Pause the source when queued output reaches the high-water mark; resume
 * it when the queue falls below the low-water mark, checked on each
 * Engine.IO `drain` and on a short timer.
 */
export function createOutputFlowController(options: OutputFlowOptions): OutputFlowController {
  const { getConn, source, limits } = options
  let paused = false
  let destroyed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let drainConn: OutputConn | null = null

  const stopWatching = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (drainConn !== null) {
      drainConn.removeListener('drain', onDrain)
      drainConn = null
    }
  }

  const check = (): void => {
    if (destroyed) {
      return
    }
    const queued = measureQueuedOutputBytes(getConn())
    const action = decideOutputFlow(queued, limits, paused)
    if (action === 'resume') {
      paused = false
      stopWatching()
      if (options.isHeldElsewhere?.() !== true) {
        source.resume()
      }
      options.debug?.('Queued output drained, resuming stream (queued=%d)', queued)
      return
    }
    if (action === 'pause') {
      paused = true
      source.pause()
      options.debug?.('Queued output above high-water mark, pausing stream (queued=%s)', queued)
    }
    if (paused) {
      watch()
    }
  }

  function onDrain(): void {
    drainConn = null
    check()
  }

  const watch = (): void => {
    stopWatching()
    const conn = getConn()
    if (conn !== null && conn !== undefined) {
      conn.once('drain', onDrain)
      drainConn = conn
    }
    timer = setTimeout(() => {
      timer = null
      check()
    }, RECHECK_MS)
  }

  return {
    afterEmit(): void {
      if (!paused) {
        check()
      }
    },
    isPaused(): boolean {
      return paused
    },
    destroy(): void {
      destroyed = true
      stopWatching()
    }
  }
}

/**
 * Resolve once queued output is below the low-water mark, or the socket
 * has closed. Exec holds its slot until then, so its output counts against
 * the socket's budget until it has left the server.
 */
export function waitForOutputDrain(
  getConn: () => OutputConn | null | undefined,
  limits: Pick<SocketBudgetLimits, 'outputLowWaterMark'>,
  isClosed: () => boolean
): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let drainConn: OutputConn | null = null

    const finish = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (drainConn !== null) {
        drainConn.removeListener('drain', onDrain)
        drainConn = null
      }
      resolve()
    }

    function onDrain(): void {
      drainConn = null
      check()
    }

    const check = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      const conn = getConn()
      if (isClosed() || conn === null || conn === undefined) {
        finish()
        return
      }
      if (isOutputDrained(measureQueuedOutputBytes(conn), limits)) {
        finish()
        return
      }
      if (drainConn === null) {
        conn.once('drain', onDrain)
        drainConn = conn
      }
      timer = setTimeout(() => {
        timer = null
        check()
      }, RECHECK_MS)
    }

    check()
  })
}

/** Waits between emits until queued output has drained; cancellable */
export interface OutputDrainWaiter {
  /**
   * Resolve at once while queued output is under the high-water mark;
   * otherwise once it is under the low-water mark, the socket has closed,
   * or the waiter is destroyed
   */
  wait(): Promise<void>
  /** Release a pending wait and stop listening */
  destroy(): void
}

/**
 * A drain waiter for one sender (an SFTP download). It measures the same
 * queue as the terminal flow control, on every transport, so a client that
 * stops fetching (a long-polling client that stops polling) stops the
 * sender too. Output that cannot be measured counts as full.
 */
export function createOutputDrainWaiter(
  getConn: () => OutputConn | null | undefined,
  limits: Pick<SocketBudgetLimits, 'outputHighWaterMark' | 'outputLowWaterMark'>,
  isClosed: () => boolean
): OutputDrainWaiter {
  let destroyed = false
  let pending: (() => void) | null = null

  const release = (): void => {
    const resolve = pending
    pending = null
    resolve?.()
  }

  return {
    wait(): Promise<void> {
      if (destroyed || isClosed()) {
        return Promise.resolve()
      }
      const queued = measureQueuedOutputBytes(getConn())
      if (queued !== null && queued < limits.outputHighWaterMark) {
        return Promise.resolve()
      }
      release()
      return new Promise<void>((resolve) => {
        pending = resolve
        waitForOutputDrain(getConn, limits, () => destroyed || isClosed())
          .then(() => {
            if (pending === resolve) {
              release()
            }
          })
          .catch(() => {
            release()
          })
      })
    },
    destroy(): void {
      destroyed = true
      release()
    }
  }
}
