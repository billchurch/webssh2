// app/socket-v2.ts
// Refactored WebSSH2Socket using pure handlers and I/O adapters

import type { Server as IOServer } from 'socket.io'
import { createNamespacedDebug } from './logger.js'
import { ServiceSocketAdapter } from './socket/adapters/service-socket-adapter.js'
import { MEMORY_REFUSED_MESSAGE } from './socket/adapters/socket-memory.js'
import { SOCKET_EVENTS } from './constants/socket-events.js'
import type { Config } from './types/config.js'
import type { Services, ProtocolType } from './services/interfaces.js'
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData,
} from './types/contracts/v1/socket.js'

const debug = createNamespacedDebug('socket:v2')

/**
 * Initialize Socket.IO with service-based architecture
 */
export default function init(
  io: IOServer<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>,
  config: Config,
  services: Services,
  protocol: ProtocolType = 'ssh'
): void {
  debug('V2 socket init() called - registering connection handler (protocol=%s)', protocol)
  io.on('connection', (socket) => {
    debug(`V2 connection handler triggered for socket ${socket.id} (protocol=${protocol})`)
    debug('Using service-based socket adapter')

    // Under memory pressure no new socket is taken on
    if (services.memory?.isOverloaded() === true) {
      services.memory.noteRefused()
      socket.emit(SOCKET_EVENTS.SSH_ERROR, MEMORY_REFUSED_MESSAGE)
      socket.disconnect(true)
      return
    }

    // ServiceSocketAdapter sets up all handlers in its constructor
    const serviceAdapter = new ServiceSocketAdapter(socket, config, services, protocol)
    // Keep reference to prevent GC (adapter manages its own lifecycle via socket events)
    // eslint-disable-next-line sonarjs/void-use -- intentional GC pin; see comment above
    void serviceAdapter //NOSONAR
  })
}
