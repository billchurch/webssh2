/**
 * Bounded collection of shell-backend command output and download data.
 *
 * The remote side decides how much a command prints, so everything the shell
 * backend keeps in memory from a channel is capped.
 *
 * @module services/sftp/shell-output
 */

import type { Result } from '../../types/result.js'
import { ok, err } from '../../utils/result.js'

export interface OutputLimitExceeded {
  readonly limit: number
}

/** True when adding `incoming` bytes to `current` stays within `limit` */
export function fitsWithin(current: number, incoming: number, limit: number): boolean {
  return current + incoming <= limit
}

/**
 * Collects a channel's output as text up to a byte limit. Once the limit is
 * exceeded, it stops keeping data and reports the overflow.
 */
export class BoundedOutput {
  private readonly parts: Buffer[] = []
  private bytes = 0
  private overflowed = false

  constructor(private readonly limit: number) {}

  /** Keep `data`, or report that it would exceed the limit */
  append(data: Buffer): Result<void, OutputLimitExceeded> {
    if (this.overflowed || !fitsWithin(this.bytes, data.length, this.limit)) {
      this.overflowed = true
      this.parts.length = 0
      return err({ limit: this.limit })
    }
    this.parts.push(data)
    this.bytes += data.length
    return ok(undefined)
  }

  text(): string {
    return Buffer.concat(this.parts).toString('utf8')
  }
}

/**
 * Split buffered download data into whole chunks of `chunkSize`, returning
 * the chunks and what is left over
 */
export function splitChunks(
  data: Buffer,
  chunkSize: number
): { readonly chunks: Buffer[]; readonly rest: Buffer } {
  const chunks: Buffer[] = []
  let offset = 0
  while (data.length - offset >= chunkSize) {
    chunks.push(data.subarray(offset, offset + chunkSize))
    offset += chunkSize
  }
  return { chunks, rest: data.subarray(offset) }
}
