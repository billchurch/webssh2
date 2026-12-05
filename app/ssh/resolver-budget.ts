// app/ssh/resolver-budget.ts
// Counts name lookups in progress, per client and in total
// (app/ssh/bounded-resolver.ts).

/** Gives back one slot; calling it more than once has no further effect. */
export type ReleaseSlot = () => void

export interface ResolverBudget {
  /** A slot for this client, or null when either limit is reached. */
  readonly tryAcquire: (clientKey: string) => ReleaseSlot | null
  /** Slots in use, for tests and debug output. */
  readonly inUse: () => number
}

/**
 * A budget of `maxInFlight` slots in total and `maxPerClient` per client.
 * Nothing waits: a request over a limit gets null at once.
 */
export function createResolverBudget(maxInFlight: number, maxPerClient: number): ResolverBudget {
  const perClient = new Map<string, number>()
  let total = 0

  const release = (clientKey: string): void => {
    total -= 1
    const next = (perClient.get(clientKey) ?? 1) - 1
    if (next <= 0) {
      perClient.delete(clientKey)
      return
    }
    perClient.set(clientKey, next)
  }

  return {
    tryAcquire: (clientKey) => {
      const count = perClient.get(clientKey) ?? 0
      if (total >= maxInFlight || count >= maxPerClient) {
        return null
      }
      total += 1
      perClient.set(clientKey, count + 1)
      let released = false
      return () => {
        if (released) {
          return
        }
        released = true
        release(clientKey)
      }
    },
    inUse: () => total
  }
}

/** What waiting for a queued slot ends with. */
export type QueuedAcquire = ReleaseSlot | 'queue-full' | 'timeout'

export interface QueuedBudgetLimits {
  readonly maxInFlight: number
  readonly maxPerClient: number
  /** Requests waiting, in total */
  readonly maxQueued: number
  /** Requests waiting, per client */
  readonly maxQueuedPerClient: number
}

export interface QueuedResolverBudget {
  /**
   * A slot for this client: at once when one is free, otherwise after
   * waiting in a first-in, first-out queue for at most `waitMs`. Refused at
   * once (`queue-full`) when the queue, or this client's share of it, is full.
   */
  readonly acquire: (clientKey: string, waitMs: number) => Promise<QueuedAcquire>
}

interface Waiter {
  readonly clientKey: string
  readonly grant: (release: ReleaseSlot) => void
}

const increment = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

const decrement = (counts: Map<string, number>, key: string): void => {
  const next = (counts.get(key) ?? 1) - 1
  if (next <= 0) {
    counts.delete(key)
    return
  }
  counts.set(key, next)
}

/**
 * A budget whose requests wait, in a bounded queue and up to a deadline,
 * instead of being refused while every slot is busy. When a slot frees, the
 * first waiter whose client is under `maxPerClient` gets it.
 */
export function createQueuedResolverBudget(limits: QueuedBudgetLimits): QueuedResolverBudget {
  const slots = createResolverBudget(limits.maxInFlight, limits.maxPerClient)
  const queue: Waiter[] = []
  const queuedPerClient = new Map<string, number>()

  const grantWaiters = (): void => {
    // In queue order; a waiter whose client is at its limit keeps its place
    for (const waiter of [...queue]) {
      const release = slots.tryAcquire(waiter.clientKey)
      if (release === null) {
        continue
      }
      queue.splice(queue.indexOf(waiter), 1)
      decrement(queuedPerClient, waiter.clientKey)
      waiter.grant(release)
    }
  }

  const withRegrant = (release: ReleaseSlot): ReleaseSlot => () => {
    release()
    grantWaiters()
  }

  return {
    acquire: (clientKey, waitMs) => {
      const immediate = queue.length === 0 ? slots.tryAcquire(clientKey) : null
      if (immediate !== null) {
        return Promise.resolve(withRegrant(immediate))
      }
      const queuedForClient = queuedPerClient.get(clientKey) ?? 0
      if (queue.length >= limits.maxQueued || queuedForClient >= limits.maxQueuedPerClient) {
        return Promise.resolve('queue-full')
      }
      return new Promise<QueuedAcquire>((settle) => {
        const timer = setTimeout(() => {
          const index = queue.indexOf(waiter)
          if (index !== -1) {
            queue.splice(index, 1)
            decrement(queuedPerClient, clientKey)
          }
          settle('timeout')
        }, Math.max(waitMs, 0))
        const waiter: Waiter = {
          clientKey,
          grant: (release) => {
            clearTimeout(timer)
            settle(withRegrant(release))
          }
        }
        queue.push(waiter)
        increment(queuedPerClient, clientKey)
        // A slot may be free for this client even though others wait
        grantWaiters()
      })
    }
  }
}
