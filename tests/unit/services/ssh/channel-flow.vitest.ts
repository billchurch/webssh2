// tests/unit/services/ssh/channel-flow.vitest.ts
// Shell channel bounds: the read buffer is lowered, overruns are detected,
// and the guard checks after each read from the connection's socket.

import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  channelBufferCap,
  channelBufferedBytes,
  coalesceChannelInput,
  detectChannelOverrun,
  guardChannelFlow,
  limitChannelReadBuffer
} from '../../../../app/services/ssh/channel-flow.js'
import { SSH_CHANNEL_LIMITS } from '../../../../app/constants/core.js'

const KIB = 1024

function fakeChannel(window: number): Readable & { stderr: Readable; incoming: { window: number } } {
  const channel = new Readable({ read: () => undefined, highWaterMark: 2048 * KIB })
  return Object.assign(channel, {
    stderr: new Readable({ read: () => undefined, highWaterMark: 2048 * KIB }),
    incoming: { window }
  })
}

describe('limitChannelReadBuffer', () => {
  it('lowers the read buffer of the channel and of its stderr', () => {
    const channel = fakeChannel(0)
    expect(limitChannelReadBuffer(channel, 64 * KIB)).toBe(true)
    expect(channel.readableHighWaterMark).toBe(64 * KIB)
    expect(channel.stderr.readableHighWaterMark).toBe(64 * KIB)
    // A paused channel now asks for no more once a little is buffered
    channel.pause()
    expect(channel.push(Buffer.alloc(64 * KIB))).toBe(false)
    expect(limitChannelReadBuffer({}, 64 * KIB)).toBe(false)
  })
})

describe('detectChannelOverrun', () => {
  it('flags a window below 0 and a buffer past one window', () => {
    const channel = fakeChannel(10)
    channel.pause()
    expect(detectChannelOverrun(channel)).toBeNull()
    channel.incoming.window = -1
    expect(detectChannelOverrun(channel)).toBe('window')
    channel.incoming.window = 0
    channel.push(Buffer.alloc(channelBufferCap()))
    channel.stderr.push(Buffer.alloc(1))
    expect(channelBufferedBytes(channel)).toBe(channelBufferCap() + 1)
    expect(detectChannelOverrun(channel)).toBe('buffer')
  })

  it('caps a channel at one window, its read buffer and a packet', () => {
    expect(channelBufferCap()).toBe(
      SSH_CHANNEL_LIMITS.WINDOW_BYTES + SSH_CHANNEL_LIMITS.READ_HIGH_WATER_BYTES + SSH_CHANNEL_LIMITS.MAX_PACKET_BYTES
    )
  })
})

describe('guardChannelFlow', () => {
  it('checks after each read, reports once, and stops when the channel closes', () => {
    const socket = new EventEmitter()
    const channel = fakeChannel(100)
    const onOverrun = vi.fn()
    guardChannelFlow({ _sock: socket }, channel, onOverrun)
    socket.emit('data')
    expect(onOverrun).not.toHaveBeenCalled()
    channel.incoming.window = -5
    socket.emit('data')
    socket.emit('data')
    expect(onOverrun).toHaveBeenCalledTimes(1)
    expect(onOverrun).toHaveBeenCalledWith('window')
    expect(socket.listenerCount('data')).toBe(0)

    const other = new EventEmitter()
    const quiet = fakeChannel(100)
    guardChannelFlow({ _sock: other }, quiet, onOverrun)
    quiet.emit('close')
    expect(other.listenerCount('data')).toBe(0)
  })

  it('does nothing without a socket', () => {
    const stop = guardChannelFlow({}, fakeChannel(0), vi.fn())
    expect(() => {
      stop()
    }).not.toThrow()
  })
})

describe('coalesceChannelInput', () => {
  it('keeps a paused channel holding blocks, not one Buffer per packet', async () => {
    const channel = fakeChannel(0)
    channel.pause()
    expect(coalesceChannelInput(channel, 1024)).toBe(true)
    for (let i = 0; i < 10_000; i++) {
      channel.push(Buffer.from([i % 256]))
    }
    await new Promise((resolve) => setImmediate(resolve))
    // Only full blocks were handed on while paused
    expect(channel.readableLength).toBe(9 * 1024)

    const chunks: Buffer[] = []
    channel.on('data', (chunk: Buffer) => chunks.push(chunk))
    channel.resume()
    await new Promise((resolve) => setImmediate(resolve))
    const all = Buffer.concat(chunks)
    expect(all).toHaveLength(10_000)
    expect(all.every((byte, i) => byte === i % 256)).toBe(true)
    expect(chunks.length).toBeLessThanOrEqual(11)
  })

  it('hands on what is pending before a large chunk and before the end', async () => {
    const channel = fakeChannel(0)
    coalesceChannelInput(channel, 1024)
    const chunks: Buffer[] = []
    channel.on('data', (chunk: Buffer) => chunks.push(chunk))
    let ended = false
    channel.on('end', () => {
      ended = true
    })
    channel.push(Buffer.from('ab'))
    channel.push(Buffer.alloc(2048, 0x43))
    channel.push(Buffer.from('d'))
    channel.push(null)
    await new Promise((resolve) => setImmediate(resolve))
    expect(Buffer.concat(chunks).toString('latin1')).toBe(`ab${'C'.repeat(2048)}d`)
    expect(ended).toBe(true)
  })

  it('merges a flowing burst into one chunk on the next turn', async () => {
    const channel = fakeChannel(0)
    coalesceChannelInput(channel, 16 * 1024)
    const chunks: Buffer[] = []
    channel.on('data', (chunk: Buffer) => chunks.push(chunk))
    for (let i = 0; i < 500; i++) {
      channel.push(Buffer.from('x'))
    }
    await new Promise((resolve) => setImmediate(resolve))
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toHaveLength(500)
  })

  it('also merges the stderr stream, and leaves a non-stream alone', () => {
    const channel = fakeChannel(0)
    coalesceChannelInput(channel, 1024)
    channel.stderr.pause()
    for (let i = 0; i < 3000; i++) {
      channel.stderr.push(Buffer.from('e'))
    }
    expect(channel.stderr.readableLength).toBe(2048)
    expect(coalesceChannelInput({}, 1024)).toBe(false)
  })
})
