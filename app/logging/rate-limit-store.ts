// app/logging/rate-limit-store.ts
// Bounded, least-recently-used store for logging rate-limit token buckets.
// One store is shared by every logger in the process, so a bucket outlives
// the socket whose events filled it.

export interface RateLimitBucketState {
  readonly tokens: number
  readonly lastRefillMs: number
}

export interface RateLimitBucketView {
  get(key: string): RateLimitBucketState | undefined
}

export interface RateLimitBucketStore extends RateLimitBucketView {
  set(key: string, bucket: RateLimitBucketState): void
  clear(): void
  size(): number
}

export const DEFAULT_RATE_LIMIT_MAX_KEYS = 10_000

export function createRateLimitBucketStore(
  maxKeys: number = DEFAULT_RATE_LIMIT_MAX_KEYS
): RateLimitBucketStore {
  const limit = Number.isInteger(maxKeys) && maxKeys > 0 ? maxKeys : DEFAULT_RATE_LIMIT_MAX_KEYS
  const buckets = new Map<string, RateLimitBucketState>()

  const get = (key: string): RateLimitBucketState | undefined => {
    const bucket = buckets.get(key)
    if (bucket === undefined) {
      return undefined
    }
    // Map iteration order is insertion order: re-inserting marks it as recent
    buckets.delete(key)
    buckets.set(key, bucket)
    return bucket
  }

  const set = (key: string, bucket: RateLimitBucketState): void => {
    buckets.delete(key)
    buckets.set(key, bucket)
    while (buckets.size > limit) {
      const oldest = buckets.keys().next()
      if (oldest.done === true) {
        return
      }
      buckets.delete(oldest.value)
    }
  }

  return {
    get,
    set,
    clear: () => {
      buckets.clear()
    },
    size: () => buckets.size
  }
}
