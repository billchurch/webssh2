// app/logging/stdout-transport.ts
// Streaming transport that writes structured logs to stdout

import type { Writable } from 'node:stream'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'

export class TransportBackpressureError extends Error {
  public readonly reason = 'queue_full'

  constructor(message: string = 'Stdout transport queue is full') {
    super(message)
    this.name = 'TransportBackpressureError'
  }
}

export interface LogTransport {
  publish(payload: string): Result<void>
  flush(): Result<void>
}

/** A transport that holds a resource (a connection, timers) until closed. */
export interface ClosableLogTransport extends LogTransport {
  close(): Result<void>
}

export interface StdoutTransportOptions {
  readonly stream?: Writable
  readonly lineSeparator?: string
  readonly maxQueueSize?: number
}

export function createStdoutTransport(options: StdoutTransportOptions = {}): LogTransport {
  const stream = options.stream ?? process.stdout
  const lineSeparator: string = options.lineSeparator ?? '\n'
  const maxQueueSize = options.maxQueueSize ?? 1000
  const queue: string[] = []
  let waitingForDrain = false
  let drainListenerAttached = false

  const publish = (payload: string): Result<void> => {
    if (waitingForDrain) {
      if (queue.length >= maxQueueSize) {
        return err(new TransportBackpressureError())
      }
      queue.push(payload)
      return ok(undefined)
    }

    const writeResult = writePayloadToStream(stream, lineSeparator, payload)
    if (!writeResult.ok) {
      return writeResult
    }

    if (!writeResult.value) {
      waitingForDrain = true
      attachDrainListener()
    }

    return ok(undefined)
  }

  const flush = (): Result<void> => {
    if (queue.length === 0) {
      waitingForDrain = false
      return ok(undefined)
    }

    while (queue.length > 0) {
      // A write that returns false has still buffered the record: take it off
      // the queue first so that it is written once, and only pause for drain
      const nextPayload = queue.shift()
      if (nextPayload === undefined) {
        continue
      }
      const writeResult = writePayloadToStream(stream, lineSeparator, nextPayload)
      if (!writeResult.ok) {
        return writeResult
      }

      if (!writeResult.value) {
        waitingForDrain = true
        attachDrainListener()
        return ok(undefined)
      }
    }

    waitingForDrain = false
    return ok(undefined)
  }

  const handleDrain = (): void => {
    const result = flush()
    if (!result.ok) {
      waitingForDrain = false
    }
  }

  function attachDrainListener(): void {
    if (drainListenerAttached) {
      return
    }
    drainListenerAttached = true
    stream.once('drain', () => {
      drainListenerAttached = false
      handleDrain()
    })
  }

  return {
    publish,
    flush
  }
}

function writePayloadToStream(
  stream: Writable,
  lineSeparator: string,
  payload: string
): Result<boolean> {
  try {
    const canWrite = stream.write(`${payload}${lineSeparator}`)
    return ok(canWrite)
  } catch (error) {
    const failure =
      error instanceof Error ? error : new Error('Failed to write structured log to stream')
    return err(failure)
  }
}
