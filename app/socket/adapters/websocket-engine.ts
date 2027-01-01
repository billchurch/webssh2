// app/socket/adapters/websocket-engine.ts
// The WebSocket server Engine.IO uses, with a short close timeout.
//
// When Engine.IO closes a WebSocket (an upgrade probe that timed out, a
// refused or shed connection), `ws` sends a close frame and keeps the TCP
// connection, and everything its receiver buffers, until the peer answers
// or 30 seconds pass. A peer that never answers could keep re-opening
// probes and hold several closing WebSockets, each with a nearly complete
// frame, at once. Browsers answer a close frame at once; past
// CONNECTION_LIMITS.WS_CLOSE_TIMEOUT_MS the TCP connection is destroyed.
//
// `ws` keeps every TCP read of an incomplete message as its own Buffer, so a
// message sent one byte per segment costs hundreds of bytes per byte; the
// number of reads per message is bounded too. So is the number of fragments:
// each is kept as its own Buffer until the message's last one arrives.

import { WebSocketServer, type ServerOptions } from 'ws'
import { CONNECTION_LIMITS, type MessagePieceLimits } from '../../constants/core.js'

/** `ws` options this version honours that @types/ws does not list (ws 8.21+ for all) */
type ServerOptionsWithLimits = ServerOptions & {
  readonly closeTimeout: number
  readonly maxBufferedChunks: number
  readonly maxFragments: number
}

/** A WebSocket server class as Engine.IO's `wsEngine` option takes it */
export type WebSocketEngine = new (options: ServerOptions, callback?: () => void) => WebSocketServer

/**
 * The WebSocket server class for Engine.IO: a short close timeout, and
 * `maxBufferedChunks` and `maxFragments`, the TCP reads and the fragments
 * one incomplete message may be held in (each is its own Buffer until the
 * message completes; `ws` closes the connection with 1008 past either).
 * Every WebSocket starts with `perMessage`; a login raises them on that
 * connection (app/services/pre-login-limit.ts).
 */
export function createWebSocketEngine(perMessage: MessagePieceLimits): WebSocketEngine {
  return class ShortCloseWebSocketServer extends WebSocketServer {
    constructor(options: ServerOptions, callback?: () => void) {
      const withLimits: ServerOptionsWithLimits = {
        ...options,
        closeTimeout: CONNECTION_LIMITS.WS_CLOSE_TIMEOUT_MS,
        maxBufferedChunks: perMessage.chunks,
        maxFragments: perMessage.fragments
      }
      super(withLimits, callback)
    }
  }
}
