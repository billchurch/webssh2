// app/utils/byte-accumulator.ts
// A growable byte buffer for data that arrives in many small chunks.

const INITIAL_CAPACITY = 4096

/**
 * A growable byte buffer: appending many small chunks costs amortised
 * copies into one allocation instead of one object per chunk.
 */
export class ByteAccumulator {
  private buffer: Buffer = Buffer.alloc(0)
  private used = 0

  get length(): number {
    return this.used
  }

  append(chunk: Buffer): void {
    const needed = this.used + chunk.length
    if (needed > this.buffer.length) {
      let capacity = Math.max(INITIAL_CAPACITY, this.buffer.length)
      while (capacity < needed) {
        capacity *= 2
      }
      const grown = Buffer.allocUnsafe(capacity)
      this.buffer.copy(grown, 0, 0, this.used)
      this.buffer = grown
    }
    chunk.copy(this.buffer, this.used)
    this.used = needed
  }

  /** Everything appended so far, as one buffer; the accumulator empties */
  take(): Buffer {
    const taken = Buffer.from(this.buffer.subarray(0, this.used))
    this.clear()
    return taken
  }

  clear(): void {
    this.buffer = Buffer.alloc(0)
    this.used = 0
  }
}
