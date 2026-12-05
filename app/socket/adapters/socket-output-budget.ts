/**
 * One socket's place in the process-wide queued-output budget.
 *
 * After each sizeable emit the socket reports what it has queued for the
 * browser (on any transport; see `measureQueuedOutputBytes`). When the total
 * across sockets passes `ssh.maxTotalQueuedOutputBytes`, the sockets holding
 * the most are disconnected until it fits again.
 *
 * @module socket/adapters/socket-output-budget
 */

import { budgetOwnerOf, dropSocket, type AdapterContext } from './service-socket-shared.js'
import { measureQueuedOutputBytes } from '../socket-budget.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { emitSocketLog } from '../../logging/socket-logger.js'

export const OUTPUT_BUDGET_MESSAGE = 'Server busy: output limit reached, disconnecting'

export interface SocketOutputBudget {
  /** Report the socket's queued output after an emit */
  afterEmit(): void
  /**
   * Ask for room before queuing `bytes` in one piece; larger holders may be
   * evicted for it. False when it does not fit.
   */
  admit(bytes: number): boolean
  /** Output queued for the browser now, plus a paused stream's buffer */
  queuedBytes(): number
  /** Leave the budget (socket closed) */
  release(): void
}

/** Track a socket's queued output in the process-wide budget */
export function trackSocketOutput(context: AdapterContext): SocketOutputBudget {
  const budget = context.services.budgets.queuedOutput
  // What waits for the browser, plus what a paused shell stream has
  // buffered from the peer behind it
  const measure = (): number => {
    const conn: unknown = Reflect.get(context.socket, 'conn')
    const paused = context.state.shellStream?.readableLength ?? 0
    return (measureQueuedOutputBytes(conn) ?? 0) + paused
  }
  const handle = budget.open({
    owner: budgetOwnerOf(context),
    measure,
    evict: () => {
      evictForOutputTotal(context, measure())
    }
  })
  return {
    afterEmit(): void {
      if (handle.isReleased()) {
        return
      }
      handle.set(measure())
      budget.enforce()
    },
    admit(bytes: number): boolean {
      if (handle.isReleased()) {
        return false
      }
      handle.set(measure())
      return handle.admit(bytes).ok
    },
    queuedBytes: measure,
    release(): void {
      handle.release()
    }
  }
}

function evictForOutputTotal(context: AdapterContext, queuedBytes: number): void {
  emitSocketLog(context, 'warn', 'socket_limit', 'Total queued output limit reached; disconnecting', {
    status: 'failure',
    reason: 'Output queued for browsers across all sockets exceeded the limit',
    data: { limit: 'total_output_queue', queued_bytes: queuedBytes }
  })
  context.socket.emit(SOCKET_EVENTS.SSH_ERROR, OUTPUT_BUDGET_MESSAGE)
  dropSocket(context)
}

/** Room for `bytes` of output queued in one piece; true when untracked */
export function admitSocketOutput(context: AdapterContext, bytes: number): boolean {
  return context.state.outputBudget?.admit(bytes) ?? true
}

/** Report the socket's queued output, when it is tracked */
export function noteSocketOutput(context: AdapterContext): void {
  context.state.outputBudget?.afterEmit()
}
