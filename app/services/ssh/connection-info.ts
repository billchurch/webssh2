// app/services/ssh/connection-info.ts
// Pure labelling of an SSH session's negotiated algorithms for the opt-in
// client connection-info view (#679).

import { findOutOfProfile, type NegotiatedAlgorithmSet } from './algorithm-audit.js'
import { parseAlgorithmAuditProfile } from '../../config/algorithm-audit.js'
import type {
  ConnectionInfoPayload,
  ConnectionSecurityTag
} from '../../types/contracts/v1/socket.js'

// ML-KEM hybrid key exchange names (mlkem768x25519-sha256,
// mlkem768nistp256-sha256, mlkem1024nistp384-sha384). The issue scopes the
// tag to ML-KEM: sntrup761x25519-sha512 is also a post-quantum hybrid but
// stays "classical" here; ssh2 negotiates neither today (#676).
const ML_KEM_KEX = /^mlkem\d+/i

const CNSA1_PROFILE = parseAlgorithmAuditProfile('cnsa1')

/**
 * Whether every negotiated algorithm is in the cnsa1 preset.
 * @pure
 */
function isCnsa1(set: NegotiatedAlgorithmSet): boolean {
  if (!CNSA1_PROFILE.ok) {
    return false
  }
  // A null MAC (AEAD cipher) is covered by the cipher check
  return findOutOfProfile(set, CNSA1_PROFILE.value).length === 0
}

/**
 * Label a negotiated set: post-quantum for an ML-KEM key exchange, cnsa1
 * when it lies wholly within the cnsa1 preset, otherwise classical.
 * @pure
 */
export function classifyNegotiated(set: NegotiatedAlgorithmSet): ConnectionSecurityTag {
  if (ML_KEM_KEX.test(set.kex)) {
    return 'post-quantum'
  }
  return isCnsa1(set) ? 'cnsa1' : 'classical'
}

/**
 * The 'connection-info' payload for a negotiated set.
 * @pure
 */
export function buildConnectionInfo(set: NegotiatedAlgorithmSet): ConnectionInfoPayload {
  return {
    kex: set.kex,
    serverHostKey: set.serverHostKey,
    cipher: set.cipher,
    tag: classifyNegotiated(set)
  }
}
