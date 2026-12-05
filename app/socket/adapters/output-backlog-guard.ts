/**
 * Inbound guard: a client that has left too much of its output unfetched
 * is dropped when it sends another request, instead of being served (and
 * queued) one more reply. This covers every reply, including error replies
 * no budget sees, and is checked in constant time per request.
 *
 * @module socket/adapters/output-backlog-guard
 */

import { dropSocket, type AdapterContext } from './service-socket-shared.js'
import { isOutputBacklogged, readOutputBacklog } from '../socket-budget.js'
import { STREAM_LIMITS } from '../../constants/core.js'
import { emitSocketLog } from '../../logging/socket-logger.js'

const LIMITS = {
  maxPackets: STREAM_LIMITS.MAX_QUEUED_OUTPUT_PACKETS,
  maxUnreadBytes: STREAM_LIMITS.MAX_SOCKET_UNREAD_BYTES
} as const

/** Check the socket's backlog before each inbound event */
export function registerOutputBacklogGuard(context: AdapterContext): void {
  // Test doubles of a socket may not carry the middleware hook
  if (typeof Reflect.get(context.socket, 'use') !== 'function') {
    return
  }
  context.socket.use((_packet, next) => {
    const backlog = readOutputBacklog(Reflect.get(context.socket, 'conn'))
    if (!isOutputBacklogged(backlog, LIMITS)) {
      next()
      return
    }
    emitSocketLog(context, 'warn', 'socket_limit', 'Client is not fetching its output; disconnecting', {
      status: 'failure',
      reason: 'Output queued for the client exceeded the limit',
      data: {
        limit: 'output_backlog',
        queued_packets: backlog.packets,
        unread_bytes: backlog.unreadBytes
      }
    })
    dropSocket(context)
  })
}
