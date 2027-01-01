// server
// app/constants/core.ts

import type { AuthMethodToken } from '../types/branded.js'

export const MESSAGES = {
  INVALID_CREDENTIALS: 'Invalid credentials format',
  SSH_CONNECTION_ERROR: 'SSH CONNECTION ERROR',
  SHELL_ERROR: 'SHELL ERROR',
  CONFIG_ERROR: 'CONFIG_ERROR',
  UNEXPECTED_ERROR: 'An unexpected error occurred',
  EXPRESS_APP_CONFIG_ERROR: 'Failed to configure Express app',
  CLIENT_FILE_ERROR: 'Error loading client file',
  FAILED_SESSION_SAVE: 'Failed to save session',
  CONFIG_VALIDATION_ERROR: 'Config validation error',
} as const

export const DEFAULTS = {
  SSH_PORT: 22,
  LISTEN_PORT: 2222,
  SSH_TERM: 'xterm-256color',
  TERM_ROWS: 24,
  TERM_COLS: 80,
  IO_PING_TIMEOUT_MS: 60_000,
  IO_PING_INTERVAL_MS: 25_000,
  IO_PATH: '/ssh/socket.io',
  CLIENT_FILE: 'client.htm',
  MAX_AUTH_ATTEMPTS: 2,
  SSH_READY_TIMEOUT_MS: 20_000,
  SSH_KEEPALIVE_INTERVAL_MS: 120_000,
  SSH_KEEPALIVE_COUNT_MAX: 10,
  HSTS_MAX_AGE_SECONDS: 31_536_000,
  SESSION_COOKIE_NAME: 'webssh2.sid',
  SESSION_TIMEOUT_MS: 86_400_000, // 24 hours
  SSO_HEADERS: {
    USERNAME: 'x-apm-username',
    // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- HTTP header name, not a password
    PASSWORD: 'x-apm-password',
    SESSION: 'x-apm-session',
  },
} as const

/**
 * Bounds for the in-memory session store. A session is "established" once an
 * SSH login has succeeded on a socket that uses it; every other stored
 * session is "provisional" (credentials posted or sent with Basic Auth but
 * not yet used, or server-configured credentials). Provisional sessions live
 * in their own smaller pool with a short lifetime, so creating many of them
 * can never evict an established session.
 */
export const SESSION_STORE_LIMITS = {
  /** Established sessions kept before the least recently saved is evicted */
  MAX_ESTABLISHED_SESSIONS: 10_000,
  /** Total serialised size of established sessions */
  MAX_ESTABLISHED_BYTES: 64 * 1024 * 1024,
  /** Provisional sessions kept before the least recently saved is evicted */
  MAX_PROVISIONAL_SESSIONS: 1000,
  /** Total serialised size of provisional sessions */
  MAX_PROVISIONAL_BYTES: 16 * 1024 * 1024,
  /** A session larger than this when serialised is not stored */
  MAX_SESSION_BYTES: 128 * 1024,
  /**
   * Established sessions one client address may hold; past it that client's
   * own least recently saved session goes, never another client's
   */
  MAX_ESTABLISHED_PER_CLIENT: 1000,
  /** Total serialised size of one client address's established sessions */
  MAX_ESTABLISHED_BYTES_PER_CLIENT: 8 * 1024 * 1024,
  /**
   * Established sessions one network (IPv4 /24, IPv6 /48) may hold; past it
   * the network's own least recently saved session goes
   */
  MAX_ESTABLISHED_PER_NETWORK: 2000,
  /** Total serialised size of one network's established sessions */
  MAX_ESTABLISHED_BYTES_PER_NETWORK: 16 * 1024 * 1024,
  /** Lifetime of a provisional session, capped by the cookie lifetime */
  PROVISIONAL_TTL_MS: 10 * 60 * 1000,
} as const

export const ENV_LIMITS = {
  MAX_PAIRS: 50,
  MAX_KEY_LENGTH: 32,
  MAX_VALUE_LENGTH: 512,
} as const

export const AUTH_METHOD_TOKENS = {
  PASSWORD: 'password',
  KEYBOARD_INTERACTIVE: 'keyboard-interactive',
  PUBLIC_KEY: 'publickey',
} as const satisfies {
  readonly PASSWORD: AuthMethodToken
  readonly KEYBOARD_INTERACTIVE: AuthMethodToken
  readonly PUBLIC_KEY: AuthMethodToken
}

export const DEFAULT_AUTH_METHODS = [
  AUTH_METHOD_TOKENS.PASSWORD,
  AUTH_METHOD_TOKENS.KEYBOARD_INTERACTIVE,
  AUTH_METHOD_TOKENS.PUBLIC_KEY,
] as const satisfies readonly AuthMethodToken[]

export const HTTP = {
  OK: 200,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  FORBIDDEN_MESSAGE: 'Forbidden',
  INTERNAL_SERVER_ERROR: 500,
  BAD_GATEWAY: 502,
  GATEWAY_TIMEOUT: 504,
  AUTHENTICATE: 'WWW-Authenticate',
  REALM: 'Basic realm="WebSSH2"',
  AUTH_REQUIRED: 'Authentication required.',
  COOKIE: 'basicauth',
  PATH: '/ssh/host/',
  SAMESITE_POLICY: 'Strict',
  SESSION_SID: 'webssh2_sid',
  CREDENTIALS_CLEARED: 'Credentials cleared.',
  INTERNAL_ERROR_MESSAGE: 'Internal server error',
  INTERNAL_ERROR_TYPE: 'InternalError',
  // Makes the browser drop its cookies and cached HTTP Basic credentials for this origin
  CLEAR_SITE_DATA_COOKIES: '"cookies"',
} as const

export const TERMINAL_LIMITS = {
  MIN_ROWS: 1,
  MAX_ROWS: 9999,
  MIN_COLS: 1,
  MAX_COLS: 9999,
} as const

export const HEADERS = {
  CONTENT_SECURITY_POLICY: 'Content-Security-Policy',
  CONTENT_SECURITY_POLICY_REPORT_ONLY: 'Content-Security-Policy-Report-Only',
  REPORTING_ENDPOINTS: 'Reporting-Endpoints',
  X_CONTENT_TYPE_OPTIONS: 'X-Content-Type-Options',
  X_FRAME_OPTIONS: 'X-Frame-Options',
  X_XSS_PROTECTION: 'X-XSS-Protection',
  REFERRER_POLICY: 'Referrer-Policy',
  PERMISSIONS_POLICY: 'Permissions-Policy',
  STRICT_TRANSPORT_SECURITY: 'Strict-Transport-Security',
  CLEAR_SITE_DATA: 'Clear-Site-Data',
} as const

/**
 * Name resolution limits for login targets (app/ssh/bounded-resolver.ts).
 * c-ares queries run off libuv's thread pool, so these can be generous.
 */
export const DNS_DEFAULTS = {
  TIMEOUT_MS: 10_000,
  // glibc waits 5 s per attempt; DNS answers that take a few seconds still arrive
  ATTEMPT_TIMEOUT_MS: 5_000,
  TRIES: 2,
  MAX_PER_CLIENT: 4,
  MAX_IN_FLIGHT: 64,
  // libuv runs getaddrinfo on at most half of its pool (4 threads by default)
  FALLBACK_MAX_IN_FLIGHT: 2,
} as const

export const TELNET_DEFAULTS = {
  PORT: 23,
  TIMEOUT_MS: 30_000,
  TERM: 'vt100',
  EXPECT_TIMEOUT_MS: 10_000,
  IO_PATH: '/telnet/socket.io',
  LOGIN_PROMPT: String.raw`login:\s*$`,
  PASSWORD_PROMPT: String.raw`[Pp]assword:\s*$`,
  FAILURE_PATTERN: 'Login incorrect|Access denied|Login failed',
  /** Largest subnegotiation payload kept; longer ones are discarded */
  MAX_SUBNEGOTIATION_BYTES: 1024,
  /** Negotiation replies are dropped while this much is queued for the peer */
  MAX_PENDING_NEGOTIATION_BYTES: 64 * 1024,
  /**
   * TERMINAL-TYPE requests answered per connection; RFC 1091 cycling needs a
   * handful, a peer asking in a loop gets no more
   */
  MAX_TERMINAL_TYPE_REPLIES: 8,
} as const

/** Process-level memory backstop (app/services/memory-backstop.ts) */
export const MEMORY_BACKSTOP = {
  /** Percent of the memory ceiling at which new work is refused and sockets shed */
  HIGH_WATER_PERCENT: 70,
  /** Percent below which shedding stops */
  LOW_WATER_PERCENT: 55,
  /** How often memory is sampled */
  INTERVAL_MS: 250,
  /** The budgets are re-measured every this many samples (once a second) */
  SWEEP_EVERY_TICKS: 4,
  /** Never shed when this many sockets or fewer are connected */
  FLOOR_SOCKETS: 4,
  /** A socket holding less than this in the budgets is never shed */
  MIN_SOCKET_BYTES: 256 * 1024,
  /**
   * Over the high-water mark with nothing to shed, a full garbage collection
   * is forced at most this often
   */
  COLLECT_EVERY_MS: 10_000,
} as const

/** What an SSH shell channel may buffer (app/services/ssh/channel-flow.ts) */
export const SSH_CHANNEL_LIMITS = {
  /** The window ssh2 grants a channel (fixed in ssh2) */
  WINDOW_BYTES: 2 * 1024 * 1024,
  /** Largest SSH packet ssh2 accepts, with its framing */
  MAX_PACKET_BYTES: 35_000,
  /**
   * A shell channel's read buffer: once this much waits unread, ssh2 stops
   * re-opening the window (ssh2's own default is the 2 MiB window)
   */
  READ_HIGH_WATER_BYTES: 64 * 1024,
  /**
   * Small chunks ssh2 hands over are merged into blocks of this size, so a
   * stream of one-byte packets costs its bytes, not one Buffer per byte
   */
  COALESCE_BYTES: 16 * 1024,
} as const

/** Logged-in sessions at once (app/services/session-capacity.ts) */
export const SESSION_CAPACITY = {
  /**
   * What one session may hold at worst: its SSH channel window and read
   * buffer (about 2.1 MiB once bounded), output queued for the browser, and
   * kernel socket buffers. Measured: about 2.6 MiB per flooding session
   */
  RESERVE_BYTES: 4 * 1024 * 1024,
  /** Share of the memory limit (percent) that sessions may reserve */
  MEMORY_PERCENT: 60,
  /** Default sessions per client address: max(MIN_PER_CLIENT, ceil(slots / PER_CLIENT_DIVISOR)) */
  MIN_PER_CLIENT: 8,
  PER_CLIENT_DIVISOR: 8,
} as const

/** Open Socket.IO connections (app/services/connection-limits.ts) */
export const CONNECTION_LIMITS = {
  /**
   * Open connections one client address (IPv6 /64) may hold: a browser tab
   * holds one, so this leaves room for many tabs and a few people behind
   * one address
   */
  MAX_SOCKETS_PER_CLIENT: 32,
  /** Open connections the gateway holds at most */
  MAX_TOTAL_SOCKETS: 2000,
  /** Refused connections are logged at most once per this interval, per limit */
  REFUSAL_LOG_INTERVAL_MS: 10_000,
  /**
   * A WebSocket the gateway closes is destroyed when its peer has not
   * answered the close frame within this time (ws's own default is 30 s)
   */
  WS_CLOSE_TIMEOUT_MS: 1000,
  /**
   * TCP reads one incoming message may arrive in, after login: each read is
   * held as its own Buffer (about 300 bytes besides its data) until the
   * message is complete. A 1 MB paste in full-size segments (MSS 1448) is
   * about 724 reads
   */
  MAX_MESSAGE_CHUNKS: 2048,
  /**
   * The same before login: a login message (a 64 KiB key at most) is about
   * 50 full-size segments
   */
  PRE_LOGIN_MAX_MESSAGE_CHUNKS: 256,
  /**
   * WebSocket fragments one incoming message may arrive in, after login
   * (ws's own default): each is held as its own Buffer (about 220 bytes
   * besides its data) until the message is complete
   */
  MAX_MESSAGE_FRAGMENTS: 16 * 1024,
  /**
   * The same before login. Chromium sends a 128 KiB message in 2 or 3
   * fragments and a 1 MB one in about 16
   */
  PRE_LOGIN_MAX_MESSAGE_FRAGMENTS: 128,
  /**
   * A connection that has not logged in and has sent nothing (not even a
   * heartbeat answer) for the ping interval plus this long is closed
   */
  PRE_LOGIN_PING_TIMEOUT_MS: 20_000,
  /** Share of the memory limit (percent) that connections not logged in may hold */
  PRE_LOGIN_MEMORY_PERCENT: 25,
  /**
   * What one connection not logged in may hold at worst, in pre-login
   * messages: an upgrade probe's frame, a closing probe's, a polling
   * request body, and the connection's own objects
   */
  PRE_LOGIN_WORST_MESSAGES: 4,
  /** Connections not logged in allowed even with little memory */
  MIN_PRE_LOGIN_SOCKETS: 64,
  /**
   * Largest inbound Socket.IO message before a login: room for the largest
   * private key a login may carry (64 KiB) with its JSON escaping and the
   * other fields; Engine.IO's 1 MB applies once logged in
   */
  MAX_PRE_LOGIN_MESSAGE_BYTES: 128 * 1024,
} as const

/** How many pieces one incoming message may arrive in */
export interface MessagePieceLimits {
  /** TCP reads */
  readonly chunks: number
  /** WebSocket fragments */
  readonly fragments: number
}

/** Before a login */
export const PRE_LOGIN_MESSAGE_PIECES: MessagePieceLimits = {
  chunks: CONNECTION_LIMITS.PRE_LOGIN_MAX_MESSAGE_CHUNKS,
  fragments: CONNECTION_LIMITS.PRE_LOGIN_MAX_MESSAGE_FRAGMENTS,
}

/** After a login */
export const MESSAGE_PIECES: MessagePieceLimits = {
  chunks: CONNECTION_LIMITS.MAX_MESSAGE_CHUNKS,
  fragments: CONNECTION_LIMITS.MAX_MESSAGE_FRAGMENTS,
}

export const STREAM_LIMITS = {
  MAX_EXEC_OUTPUT_BYTES: 10 * 1024 * 1024,      // 10MB
  OUTPUT_RATE_LIMIT_BYTES_PER_SEC: 0,           // 0 = unlimited
  SOCKET_HIGH_WATER_MARK: 16 * 1024,            // 16KB
  MAX_QUEUED_INPUT_BYTES: 4 * 1024 * 1024,      // 4MB
  MAX_CONCURRENT_EXECS: 4,
  RESIZE_MIN_INTERVAL_MS: 50,
  /** Largest single `data` payload; Socket.IO's own frame limit is 1e6 */
  MAX_INPUT_CHUNK_BYTES: 1024 * 1024,           // 1MB
  /**
   * Terminal input is written straight through only while less than this is
   * queued towards the peer (stream plus TCP socket); otherwise it is merged
   * into one buffer and written when the queue has drained
   */
  INPUT_DIRECT_WRITE_MARK: 16 * 1024,           // 16KB
  /** How often merged terminal input is checked for a drained queue */
  INPUT_FLUSH_INTERVAL_MS: 5,
  /**
   * After ending an SSH connection, how long the server has to close its
   * side before the gateway destroys the connection and drops what it queued
   */
  SSH_DISCONNECT_GRACE_MS: 2000,
  /**
   * A client that leaves this many packets unfetched (long-polling) or this
   * many bytes unread (WebSocket) is dropped when it sends more requests:
   * every request can queue a reply
   */
  MAX_QUEUED_OUTPUT_PACKETS: 4096,
  MAX_SOCKET_UNREAD_BYTES: 32 * 1024 * 1024,     // 32MB
  /** Process-wide: exec, shell-backend and SFTP read-ahead output held */
  MAX_TOTAL_EXEC_OUTPUT_BYTES: 128 * 1024 * 1024, // 128MB
  /** Process-wide: terminal input queued towards peers */
  MAX_TOTAL_QUEUED_INPUT_BYTES: 64 * 1024 * 1024, // 64MB
  /** Process-wide: output queued for browsers */
  MAX_TOTAL_QUEUED_OUTPUT_BYTES: 128 * 1024 * 1024, // 128MB
} as const
