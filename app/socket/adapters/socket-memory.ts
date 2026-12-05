/**
 * A socket's place in the process-level memory backstop: what it holds in
 * the budgets (input queued for the peer, output queued for the browser
 * including a paused stream's buffer, exec and SFTP output held for its
 * connection), and how to shed it.
 *
 * @module socket/adapters/socket-memory
 */

import { createConnectionId } from '../../types/branded.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'
import { emitSocketLog } from '../../logging/socket-logger.js'
import { dropSocket, type AdapterContext } from './service-socket-shared.js'

export const MEMORY_SHED_MESSAGE = 'Server busy: memory limit reached, disconnecting'
export const MEMORY_REFUSED_MESSAGE = 'Server busy: try again shortly'

/** Bytes accounted to this socket across the budgets */
export function socketAccountedBytes(context: AdapterContext): number {
  const { state, services } = context
  const input = state.shellInput?.queuedBytes() ?? 0
  const output = state.outputBudget?.queuedBytes() ?? 0
  return input + output + connectionHeldBytes(context, services.budgets.execOutput)
}

function connectionHeldBytes(
  context: AdapterContext,
  budget: AdapterContext['services']['budgets']['execOutput']
): number {
  const connectionId = context.state.connectionId
  if (connectionId === null || context.protocol !== 'ssh') {
    return 0
  }
  try {
    const status = context.services.ssh.getConnectionStatus(createConnectionId(connectionId))
    return status.ok && status.value !== null ? budget.bytesTagged(status.value.client) : 0
  } catch {
    return 0
  }
}

/** Shed the socket: tell the client, log, and drop it with what it holds */
export function shedSocket(context: AdapterContext): void {
  emitSocketLog(context, 'warn', 'socket_limit', 'Memory limit reached; shedding this socket', {
    status: 'failure',
    reason: 'Process memory above the high-water mark',
    data: { limit: 'memory', accounted_bytes: socketAccountedBytes(context) }
  })
  context.socket.emit(SOCKET_EVENTS.SSH_ERROR, MEMORY_SHED_MESSAGE)
  dropSocket(context)
}

/** Track the socket in the backstop; returns the function that stops it */
export function registerSocketMemory(context: AdapterContext): () => void {
  const memory = context.services.memory
  if (memory === undefined) {
    return () => undefined
  }
  return memory.register({
    usage: () => socketAccountedBytes(context),
    shed: () => {
      shedSocket(context)
    }
  })
}
