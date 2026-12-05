// app/services/host-key/host-key-verifier.ts
// Factory for SSH2 hostVerifier callback

import type { Socket } from 'socket.io'
import type { HostVerifier } from 'ssh2'
import { HostKeyService } from './host-key-service.js'
import { SOCKET_EVENTS } from '../../constants/socket-events.js'

/**
 * Options for creating a host key verifier callback
 */
export interface CreateHostKeyVerifierOptions {
  hostKeyService: HostKeyService
  socket: Socket
  host: string
  port: number
  log: (...args: unknown[]) => void
  timeout?: number
  /**
   * Aborted when the SSH connection ends (close, error or connect timeout).
   * A pending client prompt is then dropped without calling `verify`, which
   * ssh2 must never receive after its connection is gone.
   */
  signal?: AbortSignal
}

/**
 * Payload emitted with hostkey:verify to prompt the client
 */
interface HostKeyVerifyPayload {
  host: string
  port: number
  algorithm: string
  fingerprint: string
  key: string
}

/**
 * Payload emitted with hostkey:verified on success
 */
interface HostKeyVerifiedPayload {
  host: string
  port: number
  algorithm: string
  fingerprint: string
  source: 'server' | 'client'
}

/**
 * Payload emitted with hostkey:mismatch on key mismatch
 */
interface HostKeyMismatchPayload {
  host: string
  port: number
  algorithm: string
  presentedFingerprint: string
  storedFingerprint: string
  source: 'server' | 'client'
  /** Algorithm of the stored key the fingerprint belongs to */
  storedAlgorithm?: string
}

/**
 * Payload emitted with hostkey:alert for unknown key alerts
 */
interface HostKeyAlertPayload {
  host: string
  port: number
  algorithm: string
  fingerprint: string
}

/**
 * Payload emitted with hostkey:rejected when key is rejected
 */
interface HostKeyRejectedPayload {
  host: string
  port: number
  algorithm: string
  fingerprint: string
}

/**
 * Client response to a host key verification prompt
 */
interface HostKeyVerifyResponse {
  action: 'accept' | 'reject' | 'trusted'
}

const DEFAULT_TIMEOUT = 30000

/**
 * Extract the algorithm name from an SSH public key buffer.
 *
 * SSH public key wire format: 4-byte big-endian length + algorithm string + key data.
 * Returns 'unknown' if the buffer is too short to parse.
 */
export function extractAlgorithm(keyBuffer: Buffer): string {
  if (keyBuffer.length < 4) {
    return 'unknown'
  }
  const algLength = keyBuffer.readUInt32BE(0)
  if (keyBuffer.length < 4 + algLength) {
    return 'unknown'
  }
  return keyBuffer.subarray(4, 4 + algLength).toString('ascii')
}

/**
 * Wrap ssh2's verify callback so it runs at most once, never after the
 * connection's signal has aborted, and never throws into a timer or socket
 * listener (an uncaught throw there would end the process).
 */
export function guardVerifyCallback(
  verify: (valid: boolean) => void,
  log: (...args: unknown[]) => void,
  signal?: AbortSignal
): (valid: boolean) => void {
  let called = false
  return (valid: boolean): void => {
    if (called) {
      return
    }
    called = true
    if (signal?.aborted === true) {
      log('Host key verification answered after the connection ended; ignored')
      return
    }
    try {
      verify(valid)
    } catch (error) {
      log('Host key verify callback failed:', error instanceof Error ? error.message : 'unknown error')
    }
  }
}

/**
 * A presented key and the target it was presented for
 */
interface PresentedHostKey {
  host: string
  port: number
  algorithm: string
  base64Key: string
  fingerprint: string
}

/**
 * What every verification step needs besides the key
 */
interface VerificationContext {
  hostKeyService: HostKeyService
  socket: Socket
  log: (...args: unknown[]) => void
  timeout: number
  verify: (valid: boolean) => void
  signal: AbortSignal | undefined
}

/**
 * Create a hostVerifier callback for SSH2 Client.connect().
 *
 * Decision tree:
 * 1. Feature disabled -> verify(true)
 * 2. Server store lookup (per host:port, not per algorithm):
 *    - trusted -> emit verified, verify(true)
 *    - mismatch -> emit mismatch, verify(false). Also when the store holds
 *      keys for the host but none of the presented type.
 *    - unknown (no key at all for the host:port) -> fall through
 * 3. Client store enabled -> emit verify, await client response
 *    - trusted -> emit verified, verify(true)
 *    - accept -> emit verified, verify(true); with unknownKeyAction
 *      'reject', emit rejected, verify(false)
 *    - reject -> verify(false)
 *    - timeout -> verify(false)
 * 4. Client store disabled and server store has no key -> apply
 *    unknownKeyAction:
 *    - alert -> emit alert, verify(true)
 *    - reject -> emit rejected, verify(false)
 *    - prompt -> emit verify, await client response
 */
export function createHostKeyVerifier(
  options: CreateHostKeyVerifierOptions
): HostVerifier {
  const {
    hostKeyService,
    socket,
    host,
    port,
    log,
    timeout = DEFAULT_TIMEOUT,
    signal,
  } = options

  return (key: Buffer, rawVerify: (valid: boolean) => void): void => {
    const verify = guardVerifyCallback(rawVerify, log, signal)
    // Step 1: Feature disabled
    if (!hostKeyService.isEnabled) {
      verify(true)
      return
    }

    const base64Key = key.toString('base64')
    const presented: PresentedHostKey = {
      host,
      port,
      algorithm: extractAlgorithm(key),
      base64Key,
      fingerprint: HostKeyService.computeFingerprint(base64Key),
    }
    const context: VerificationContext = { hostKeyService, socket, log, timeout, verify, signal }

    log('Host key verification for', host, port, presented.algorithm, presented.fingerprint)

    // Step 2: Server store lookup
    if (hostKeyService.serverStoreEnabled && answeredByServerStore(context, presented)) {
      return
    }

    // Step 3: Client store lookup
    if (hostKeyService.clientStoreEnabled) {
      awaitClientVerification(context, presented)
      return
    }

    // Step 4: No store has the key -> apply unknownKeyAction
    applyUnknownKeyAction(context, presented)
  }
}

/**
 * Check the server store. Returns true when it decided (trusted or
 * mismatch), false when it holds no key for the host:port.
 */
function answeredByServerStore(
  context: VerificationContext,
  presented: PresentedHostKey
): boolean {
  const { hostKeyService, socket, log, verify } = context
  const { host, port, algorithm, base64Key, fingerprint } = presented
  const lookupResult = hostKeyService.serverLookup(host, port, algorithm, base64Key)

  if (lookupResult.status === 'trusted') {
    log('Host key trusted by server store')
    const payload: HostKeyVerifiedPayload = { host, port, algorithm, fingerprint, source: 'server' }
    socket.emit(SOCKET_EVENTS.HOSTKEY_VERIFIED, payload)
    verify(true)
    return true
  }

  if (lookupResult.status === 'mismatch') {
    log(
      'Host key MISMATCH detected by server store:',
      lookupResult.reason ?? 'key-changed',
      'presented', algorithm,
      'stored', lookupResult.storedAlgorithm ?? 'unknown'
    )
    const storedFingerprint = lookupResult.storedKey === undefined
      ? 'unknown'
      : HostKeyService.computeFingerprint(lookupResult.storedKey)
    const payload: HostKeyMismatchPayload = {
      host,
      port,
      algorithm,
      presentedFingerprint: fingerprint,
      storedFingerprint,
      source: 'server',
      ...(lookupResult.storedAlgorithm === undefined
        ? {}
        : { storedAlgorithm: lookupResult.storedAlgorithm }),
    }
    socket.emit(SOCKET_EVENTS.HOSTKEY_MISMATCH, payload)
    verify(false)
    return true
  }

  log('Host key unknown in server store, checking client store')
  return false
}

/**
 * Refuse a key by policy: emit hostkey:rejected and verify(false)
 */
function rejectByPolicy(context: VerificationContext, presented: PresentedHostKey): void {
  const { host, port, algorithm, fingerprint } = presented
  const payload: HostKeyRejectedPayload = { host, port, algorithm, fingerprint }
  context.socket.emit(SOCKET_EVENTS.HOSTKEY_REJECTED, payload)
  context.verify(false)
}

/**
 * Apply unknownKeyAction to a key that no store has (client store disabled)
 */
function applyUnknownKeyAction(context: VerificationContext, presented: PresentedHostKey): void {
  const { hostKeyService, socket, log, verify } = context
  const action = hostKeyService.unknownKeyAction

  if (action === 'alert') {
    log('Unknown key action: alert')
    const { host, port, algorithm, fingerprint } = presented
    const payload: HostKeyAlertPayload = { host, port, algorithm, fingerprint }
    socket.emit(SOCKET_EVENTS.HOSTKEY_ALERT, payload)
    verify(true)
    return
  }

  if (action === 'reject') {
    log('Unknown key action: reject')
    rejectByPolicy(context, presented)
    return
  }

  // action === 'prompt'
  log('Unknown key action: prompt')
  awaitClientVerification(context, presented)
}

/**
 * Emit a verify event to the client and wait for their response
 * with a configurable timeout.
 *
 * 'trusted' (the browser store has the key) is honoured. 'accept' (the user
 * accepted an unknown key) is honoured unless unknownKeyAction is 'reject'.
 */
function awaitClientVerification(context: VerificationContext, presented: PresentedHostKey): void {
  const { hostKeyService, socket, log, timeout, verify, signal } = context
  const { host, port, algorithm, base64Key, fingerprint } = presented
  if (signal?.aborted === true) {
    log('Connection ended before the host key prompt')
    return
  }
  const verifyPayload: HostKeyVerifyPayload = {
    host,
    port,
    algorithm,
    fingerprint,
    key: base64Key,
  }

  const cleanup = (): void => {
    clearTimeout(timer)
    socket.removeListener(SOCKET_EVENTS.HOSTKEY_VERIFY_RESPONSE, handler)
    socket.removeListener('disconnect', onDisconnect)
    signal?.removeEventListener('abort', onAbort)
  }

  // The SSH connection ended while the prompt was open: drop the prompt and
  // never answer ssh2
  const onAbort = (): void => {
    log('Connection ended during host key verification')
    cleanup()
  }

  const handler = (response: unknown): void => {
    cleanup()

    // Validate untrusted client payload
    if (
      typeof response !== 'object' ||
      response === null ||
      !('action' in response) ||
      typeof (response as HostKeyVerifyResponse).action !== 'string'
    ) {
      log('Invalid host key verify response, treating as reject')
      verify(false)
      return
    }

    const action = (response as HostKeyVerifyResponse).action

    if (action === 'accept' && hostKeyService.unknownKeyAction === 'reject') {
      log('Client accepted an unknown host key; refused by unknownKeyAction reject')
      rejectByPolicy(context, presented)
      return
    }

    if (action === 'accept' || action === 'trusted') {
      log('Client accepted host key')
      const verifiedPayload: HostKeyVerifiedPayload = {
        host,
        port,
        algorithm,
        fingerprint,
        source: 'client',
      }
      socket.emit(SOCKET_EVENTS.HOSTKEY_VERIFIED, verifiedPayload)
      verify(true)
      return
    }

    // action === 'reject' or unrecognized
    log('Client rejected host key')
    verify(false)
  }

  const onDisconnect = (): void => {
    log('Client disconnected during host key verification')
    cleanup()
    verify(false)
  }

  const timer = setTimeout(() => {
    log('Host key verification timed out')
    cleanup()
    verify(false)
  }, timeout)

  socket.once(SOCKET_EVENTS.HOSTKEY_VERIFY_RESPONSE, handler)
  socket.once('disconnect', onDisconnect)
  signal?.addEventListener('abort', onAbort, { once: true })
  socket.emit(SOCKET_EVENTS.HOSTKEY_VERIFY, verifyPayload)
}
