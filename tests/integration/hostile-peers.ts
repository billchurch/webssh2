// tests/integration/hostile-peers.ts
// SSH servers built in the test that behave the way a hostile server can:
// exec commands that print a lot and never finish, and an SFTP server that
// accepts reads and never answers them. Used by process-budgets.vitest.ts.

import type { AddressInfo } from 'node:net'
import {
  Server as SshServer,
  type Connection,
  type Session as SshSession,
  type ServerChannel,
  type SFTPWrapper
} from 'ssh2'
import { TEST_NETWORK, TEST_PASSWORD, TEST_USERNAME } from '../test-constants.js'
import { generateTestHostKey } from './test-host-keys.js'

type Closer = () => Promise<void>

export interface HostilePeer {
  readonly port: number
  /** Exec channels opened so far */
  execs(): number
  /** SFTP READ requests received so far */
  reads(): number
  /** SFTP READDIR requests received so far */
  readdirs(): number
  /** Shell output bytes sent so far (only with `shellFloodCounted`) */
  shellBytesSent(): number
  close: Closer
}

export interface HostilePeerOptions {
  /** Bytes each exec prints before it goes quiet (it never exits) */
  readonly execBytes?: number
  /** Exit each exec after printing, instead of staying open */
  readonly execExits?: boolean
  /** The byte each exec prints (default 0x41, `A`) */
  readonly execFill?: number
  /** Print exec output in packets of this many bytes (default: large writes) */
  readonly execPacketBytes?: number
  /** Shell output in packets of this many bytes (shellFloodCounted only; default 32 KiB) */
  readonly shellPacketBytes?: number
  /** Size the SFTP server reports for every file */
  readonly sftpFileSize?: number
  /** Answer READ with data; by default reads are never answered */
  readonly sftpAnswersReads?: boolean
  /** Never answer WRITE; by default writes are acknowledged */
  readonly sftpWithholdsWrites?: boolean
  /** Open shells that print without end, as fast as the window allows */
  readonly shellFlood?: boolean
  /**
   * Like shellFlood, but sends only what the window allows at the moment
   * and counts it, so a test knows how much the gateway took in
   */
  readonly shellFloodCounted?: boolean
  /** Open shells that send output past the window, ignoring flow control */
  readonly shellOverrun?: boolean
  /** Answer every READDIR with another batch, never end of directory */
  readonly sftpEndlessListing?: boolean
  /** Each listed name: `sftpNameChar` repeated `sftpNameLength` times, then a number */
  readonly sftpNameChar?: string
  readonly sftpNameLength?: number
}

const STATUS_OK = 0
const STATUS_EOF = 1
const LISTING_BATCH = 100
const REGULAR_FILE_MODE = 0o100644
const WRITE_CHUNK = 64 * 1024

function acceptPassword(client: Connection): void {
  client.on('authentication', (ctx) => {
    if (ctx.method === 'password' && ctx.username === TEST_USERNAME && ctx.password === TEST_PASSWORD) {
      ctx.accept()
      return
    }
    ctx.reject(['password'])
  })
}

/**
 * Write `total` bytes as packets of `packetBytes`, only while the window has
 * room, yielding between batches so the socket keeps flushing
 */
function printSmallPackets(channel: ServerChannel, total: number, packetBytes: number, then: () => void): void {
  const packet = Buffer.alloc(packetBytes, 0x41)
  let left = total
  const step = (): void => {
    for (let i = 0; i < 2000 && left > 0 && outgoingWindow(channel) >= packetBytes; i++) {
      channel.write(packet)
      left -= packetBytes
    }
    if (left > 0) {
      setImmediate(step)
    } else {
      then()
    }
  }
  channel.on('error', () => undefined)
  step()
}

/** Write `total` bytes of output in pieces, without waiting for the window */
function printBytes(channel: ServerChannel, total: number, fill: number, then: () => void): void {
  let left = total
  while (left > 0) {
    const size = Math.min(WRITE_CHUNK, left)
    channel.write(Buffer.alloc(size, fill))
    left -= size
  }
  then()
}

function serveSftp(
  sftp: SFTPWrapper,
  options: HostilePeerOptions,
  onRead: () => void,
  onReaddir: () => void
): void {
  const fileSize = options.sftpFileSize ?? 0
  const attrs = { mode: REGULAR_FILE_MODE, uid: 0, gid: 0, size: fileSize, atime: 0, mtime: 0 }
  sftp.on('STAT', (reqid) => {
    sftp.attrs(reqid, attrs)
  })
  sftp.on('LSTAT', (reqid) => {
    sftp.attrs(reqid, attrs)
  })
  sftp.on('OPEN', (reqid) => {
    sftp.handle(reqid, Buffer.from('h'))
  })
  sftp.on('READ', (reqid, _handle, offset, length) => {
    onRead()
    if (options.sftpAnswersReads === true) {
      const size = Math.max(0, Math.min(length, fileSize - offset))
      sftp.data(reqid, Buffer.alloc(size, 0x42))
    }
    // Otherwise withheld: the gateway holds a buffer for every read it sends
  })
  sftp.on('WRITE', (reqid) => {
    if (options.sftpWithholdsWrites !== true) {
      sftp.status(reqid, STATUS_OK)
    }
  })
  sftp.on('OPENDIR', (reqid) => {
    sftp.handle(reqid, Buffer.from('d'))
  })
  sftp.on('READDIR', (reqid) => {
    onReaddir()
    if (options.sftpEndlessListing === true) {
      const stem = (options.sftpNameChar ?? 'f').repeat(options.sftpNameLength ?? 1)
      const batch = Array.from({ length: LISTING_BATCH }, (_, i) => ({
        filename: `${stem}${String(i)}`,
        longname: `-rw-r--r-- 1 u u 0 Jan 1 00:00 ${stem}${String(i)}`,
        attrs
      }))
      sftp.name(reqid, batch)
      return
    }
    sftp.status(reqid, STATUS_EOF)
  })
  sftp.on('CLOSE', (reqid) => {
    sftp.status(reqid, STATUS_OK)
  })
  sftp.on('REALPATH', (reqid) => {
    sftp.name(reqid, [{ filename: '/', longname: '/', attrs }])
  })
}

/** Write to a channel until it refuses, then again on each drain */
function floodChannel(channel: ServerChannel): void {
  const block = Buffer.alloc(WRITE_CHUNK, 0x46)
  const pump = (): void => {
    while (channel.write(block)) {
      // keep writing while the window has room
    }
  }
  channel.on('drain', pump)
  channel.on('error', () => undefined)
  pump()
}

const COUNTED_BLOCK = 32 * 1024
const OVERRUN_BLOCK = 30_000

function outgoingWindow(channel: ServerChannel): number {
  const outgoing: unknown = Reflect.get(channel, 'outgoing')
  const window: unknown = typeof outgoing === 'object' && outgoing !== null ? Reflect.get(outgoing, 'window') : 0
  return typeof window === 'number' ? window : 0
}

/** Send only while the window has room, counting what is sent */
function floodWithinWindow(channel: ServerChannel, counters: { shellBytes: number }, packetBytes: number): void {
  const block = Buffer.alloc(packetBytes, 0x47)
  const timer = setInterval(() => {
    for (let i = 0; i < 4000 && outgoingWindow(channel) >= packetBytes; i++) {
      channel.write(block)
      counters.shellBytes += packetBytes
    }
  }, 1)
  channel.on('close', () => {
    clearInterval(timer)
  })
  channel.on('error', () => undefined)
}

/** Send channel data straight through the protocol, past any window */
function floodPastWindow(client: Connection, channel: ServerChannel): void {
  const protocol: unknown = Reflect.get(client, '_protocol')
  const outgoing: unknown = Reflect.get(channel, 'outgoing')
  const id: unknown = typeof outgoing === 'object' && outgoing !== null ? Reflect.get(outgoing, 'id') : undefined
  const send: unknown = typeof protocol === 'object' && protocol !== null ? Reflect.get(protocol, 'channelData') : undefined
  if (typeof send !== 'function' || typeof id !== 'number') {
    throw new Error('ssh2 protocol cannot send channel data')
  }
  // Not a divisor of the window, so the window goes below 0 rather than to 0
  const block = Buffer.alloc(OVERRUN_BLOCK, 0x48)
  const timer = setInterval(() => {
    for (let i = 0; i < 16; i++) {
      Reflect.apply(send, protocol, [id, block])
    }
  }, 5)
  channel.on('close', () => {
    clearInterval(timer)
  })
  client.on('close', () => {
    clearInterval(timer)
  })
}

function serveShell(
  client: Connection,
  channel: ServerChannel,
  options: HostilePeerOptions,
  counters: { shellBytes: number }
): void {
  if (options.shellFlood === true) {
    floodChannel(channel)
  } else if (options.shellFloodCounted === true) {
    floodWithinWindow(channel, counters, options.shellPacketBytes ?? COUNTED_BLOCK)
  } else if (options.shellOverrun === true) {
    floodPastWindow(client, channel)
  }
}

function serveSession(
  client: Connection,
  session: SshSession,
  options: HostilePeerOptions,
  counters: { execs: number; reads: number; readdirs: number; shellBytes: number }
): void {
  session.on('exec', (acceptExec) => {
    counters.execs += 1
    const channel = acceptExec()
    const finish = (): void => {
      if (options.execExits === true) {
        channel.exit(0)
        channel.end()
      }
    }
    if (options.execPacketBytes === undefined) {
      printBytes(channel, options.execBytes ?? 0, options.execFill ?? 0x41, finish)
    } else {
      printSmallPackets(channel, options.execBytes ?? 0, options.execPacketBytes, finish)
    }
  })
  session.on('pty', (acceptPty) => {
    acceptPty()
  })
  session.on('window-change', () => undefined)
  session.on('shell', (acceptShell) => {
    serveShell(client, acceptShell(), options, counters)
  })
  session.on('sftp', (acceptSftp) => {
    serveSftp(
      acceptSftp(),
      options,
      () => {
        counters.reads += 1
      },
      () => {
        counters.readdirs += 1
      }
    )
  })
}

/** Start an SSH server with the behaviour in `options` on a loopback port */
export async function startHostilePeer(options: HostilePeerOptions): Promise<HostilePeer> {
  const hostKey = generateTestHostKey()
  const counters = { execs: 0, reads: 0, readdirs: 0, shellBytes: 0 }
  const clients: Connection[] = []
  const server = new SshServer({ hostKeys: [hostKey] }, (client) => {
    clients.push(client)
    client.on('error', () => undefined)
    acceptPassword(client)
    client.on('session', (accept) => {
      serveSession(client, accept(), options, counters)
    })
  })
  const port = await new Promise<number>((resolve) => {
    server.listen(0, TEST_NETWORK.LOOPBACK_IP, () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
  return {
    port,
    execs: () => counters.execs,
    reads: () => counters.reads,
    readdirs: () => counters.readdirs,
    shellBytesSent: () => counters.shellBytes,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of clients) {
          client.end()
        }
        server.close(() => {
          resolve()
        })
      })
  }
}
