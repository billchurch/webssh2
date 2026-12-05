// app/security-posture.ts
// Pure audit of security-relevant configuration defaults.
// Emits warnings for permissive defaults so operators harden deployments.

import type { Config, TrustProxySetting } from './types/config.js'
import { isTrustProxyEnabled } from './config/trust-proxy.js'
import { requiresSecureCookie } from './security/session-cookie-guard.js'
import { allowAllFamily } from './ssh/subnet-entry.js'

export interface SecurityPostureWarning {
  readonly check:
    | 'host_key_verification_disabled'
    | 'ssh_allowed_subnets_empty'
    | 'telnet_allowed_subnets_empty'
    | 'ssh_allowed_subnets_allow_all'
    | 'telnet_allowed_subnets_allow_all'
    | 'csp_not_enforced'
    | 'csp_disabled'
    | 'csp_connect_src_wildcard'
    | 'ssh_weak_algorithms_allowed'
    | 'session_secret_example_value'
    | 'session_cookie_prefix_needs_https'
  readonly configKey: string
  readonly message: string
  readonly remediation: string
  /** The algorithms a ssh_weak_algorithms_allowed warning names */
  readonly algorithms?: readonly string[]
}

/** The ssh.algorithms lists the weak-algorithm check reads */
interface AlgorithmListsView {
  readonly kex?: readonly string[]
  readonly serverHostKey?: readonly string[]
  readonly cipher?: readonly string[]
  readonly hmac?: readonly string[]
}

// Structural view of the fields this audit inspects. Everything is optional
// so the audit tolerates partial or hand-built configs without crashing.
interface SecurityPostureView {
  readonly ssh?: {
    readonly hostKeyVerification?: { readonly enabled?: boolean }
    readonly allowedSubnets?: readonly string[]
    readonly algorithms?: AlgorithmListsView
  }
  readonly telnet?: {
    readonly enabled?: boolean
    readonly allowedSubnets?: readonly string[]
  }
  readonly csp?: { readonly mode?: string }
  readonly http?: { readonly origins?: readonly string[]; readonly trustProxy?: TrustProxySetting }
  readonly session?: { readonly secret?: string; readonly name?: string }
}

const HOST_KEY_WARNING: SecurityPostureWarning = {
  check: 'host_key_verification_disabled',
  configKey: 'ssh.hostKeyVerification.enabled',
  message:
    'SECURITY WARNING: SSH host key verification is DISABLED (default). ' +
    'The gateway will accept ANY SSH host key, exposing sessions to man-in-the-middle attacks.',
  remediation:
    'Set ssh.hostKeyVerification.enabled=true (WEBSSH2_SSH_HOSTKEY_ENABLED=true), ' +
    "recommended with unknownKeyAction='prompt'. See SECURITY.md 'Default security posture'."
}

const SSH_SUBNETS_WARNING: SecurityPostureWarning = {
  check: 'ssh_allowed_subnets_empty',
  configKey: 'ssh.allowedSubnets',
  message:
    'SECURITY WARNING: ssh.allowedSubnets is empty (default). ' +
    'The gateway will connect to ANY host/port requested by clients (open SSH proxy / SSRF).',
  remediation:
    'Restrict destinations by setting ssh.allowedSubnets ' +
    "(WEBSSH2_SSH_ALLOWED_SUBNETS, CIDR list). See SECURITY.md 'Default security posture'."
}

const TELNET_SUBNETS_WARNING: SecurityPostureWarning = {
  check: 'telnet_allowed_subnets_empty',
  configKey: 'telnet.allowedSubnets',
  message:
    'SECURITY WARNING: telnet.allowedSubnets is empty (default) while telnet is enabled. ' +
    'The gateway will connect to ANY host/port requested by clients (open telnet proxy / SSRF).',
  remediation:
    'Restrict destinations by setting telnet.allowedSubnets ' +
    "(WEBSSH2_TELNET_ALLOWED_SUBNETS, CIDR list). See SECURITY.md 'Default security posture'."
}

const CSP_NOT_ENFORCED_WARNING: SecurityPostureWarning = {
  check: 'csp_not_enforced',
  configKey: 'csp.mode',
  message:
    'SECURITY WARNING: Content-Security-Policy is in report-only mode (csp.mode=report-only). ' +
    'The tightened policy is advertised and violations are reported, but NOT blocked - ' +
    'inline scripts and injected content still execute.',
  remediation:
    "Set csp.mode=enforce (WEBSSH2_CSP_MODE=enforce) after a clean report-only bake. " +
    "See SECURITY.md 'Content-Security-Policy'."
}

const CSP_DISABLED_WARNING: SecurityPostureWarning = {
  check: 'csp_disabled',
  configKey: 'csp.mode',
  message:
    'SECURITY WARNING: Content-Security-Policy is disabled (csp.mode=off). ' +
    'No CSP header is sent, so the browser applies no script/connect/frame restrictions ' +
    'to the served terminal page.',
  remediation:
    "Set csp.mode=report-only to begin a rollout, then enforce (WEBSSH2_CSP_MODE). " +
    "See SECURITY.md 'Content-Security-Policy'."
}

const CSP_CONNECT_WILDCARD_WARNING: SecurityPostureWarning = {
  check: 'csp_connect_src_wildcard',
  configKey: 'http.origins',
  message:
    'SECURITY WARNING: csp.mode=enforce with wildcard http.origins (*:*). ' +
    'connect-src cannot be tightened beyond self while CORS is wildcard.',
  remediation:
    'Set http.origins to an explicit allowlist (WEBSSH2_HTTP_ORIGINS) or add socket ' +
    'origins to csp.connectSrc. See SECURITY.md.'
}

/**
 * Session secrets that WebSSH2's examples and documentation have published.
 * A deployment that copied one has a secret anyone can read.
 */
export const EXAMPLE_SESSION_SECRETS: ReadonlySet<string> = new Set([
  'secret',
  'mysecret',
  'hardcoded',
  'your-secret-key',
  'custom-secret-key',
  'change-this-secret',
  'strong-random-secret',
  'change-this-in-production',
  'change-this-secret-in-production',
  'development-secret-change-in-production'
])

const SESSION_SECRET_EXAMPLE_WARNING: SecurityPostureWarning = {
  check: 'session_secret_example_value',
  configKey: 'session.secret',
  message:
    'SECURITY WARNING: the session secret is a value published in the WebSSH2 examples or ' +
    'documentation. Anyone who knows it can forge session cookies.',
  remediation:
    'Set session.secret (WEBSSH2_SESSION_SECRET) to a random value, for example ' +
    "from `openssl rand -hex 32`. See SECURITY.md 'Default security posture'."
}

const SESSION_COOKIE_PREFIX_WARNING: SecurityPostureWarning = {
  check: 'session_cookie_prefix_needs_https',
  configKey: 'session.name',
  message:
    'SECURITY WARNING: session.name has a __Host- or __Secure- prefix, so the session cookie ' +
    'is always sent with Secure, but http.trustProxy is not set. The gateway only knows a ' +
    'request came over HTTPS through a trusted proxy, so it will not set the cookie and ' +
    'logins will not keep their session.',
  remediation:
    'Serve the gateway over HTTPS behind a proxy and set http.trustProxy ' +
    '(WEBSSH2_HTTP_TRUST_PROXY), or use a session.name without the prefix. ' +
    "See SECURITY.md 'Session cookie'."
}

/** A Secure-only cookie name needs a trusted HTTPS proxy to be set at all. */
function sessionCookieWarnings(view: SecurityPostureView): SecurityPostureWarning[] {
  const name = view.session?.name
  if (typeof name === 'string' && requiresSecureCookie(name) && !isTrustProxyEnabled(view.http?.trustProxy)) {
    return [SESSION_COOKIE_PREFIX_WARNING]
  }
  return []
}

// SHA-1 key exchange, host key signatures and MACs, and CBC-mode ciphers
const isSha1Kex = (name: string): boolean => name.endsWith('-sha1')
const isSha1HostKey = (name: string): boolean => name === 'ssh-rsa' || name === 'ssh-dss'
const isSha1Mac = (name: string): boolean => name.startsWith('hmac-sha1')
const isCbcCipher = (name: string): boolean => name.includes('-cbc')

/**
 * The SHA-1 and CBC algorithms the effective ssh.algorithms lists allow,
 * in kex, host key, cipher, MAC order.
 * @pure
 */
export function findWeakAlgorithms(algorithms: AlgorithmListsView): string[] {
  return [
    ...(algorithms.kex ?? []).filter(isSha1Kex),
    ...(algorithms.serverHostKey ?? []).filter(isSha1HostKey),
    ...(algorithms.cipher ?? []).filter(isCbcCipher),
    ...(algorithms.hmac ?? []).filter(isSha1Mac)
  ]
}

function weakAlgorithmsWarning(weak: readonly string[]): SecurityPostureWarning {
  return {
    check: 'ssh_weak_algorithms_allowed',
    configKey: 'ssh.algorithms',
    message:
      'SECURITY WARNING: the SSH algorithm lists allow SHA-1 or CBC algorithms, ' +
      `which a server offering nothing stronger will negotiate: ${weak.join(', ')}.`,
    remediation:
      'Remove them from ssh.algorithms, or set ssh.algorithms.preset ' +
      '(WEBSSH2_SSH_ALGORITHMS_PRESET) to cnsa1. To see which servers still ' +
      'negotiate them, enable ssh.algorithmAudit (docs/logging.md).',
    algorithms: [...weak]
  }
}

/**
 * The warning for an allowedSubnets list with an entry that admits every
 * address of a family (`0.0.0.0/0`, `*.*.*.*`, `::/0`), which for that
 * family is the same as no restriction
 * @pure
 */
function allowAllSubnetsWarning(
  protocol: 'ssh' | 'telnet',
  subnets: readonly string[] | undefined
): SecurityPostureWarning | undefined {
  const opened = new Set((subnets ?? []).map(allowAllFamily))
  const families = (['IPv4', 'IPv6'] as const).filter((family) => opened.has(family))
  if (families.length === 0) {
    return undefined
  }
  const configKey = `${protocol}.allowedSubnets`
  return {
    check: protocol === 'ssh' ? 'ssh_allowed_subnets_allow_all' : 'telnet_allowed_subnets_allow_all',
    configKey,
    message:
      `SECURITY WARNING: ${configKey} has an entry that allows every ` +
      `${families.join(' and ')} address, the same as no restriction for it. ` +
      `The gateway will connect to ANY such host/port requested by clients.`,
    remediation:
      `Replace the /0 or *.*.*.* entry in ${configKey} with the subnets clients need. ` +
      "See SECURITY.md 'Default security posture'."
  }
}

function isSubnetListEmpty(subnets: readonly string[] | undefined): boolean {
  return subnets === undefined || subnets.filter((s) => s.trim().length > 0).length === 0
}

export function auditSecurityPosture(config: Config): SecurityPostureWarning[] {
  const view: SecurityPostureView = config
  const warnings: SecurityPostureWarning[] = []

  if (view.ssh?.hostKeyVerification?.enabled !== true) {
    warnings.push(HOST_KEY_WARNING)
  }

  if (isSubnetListEmpty(view.ssh?.allowedSubnets)) {
    warnings.push(SSH_SUBNETS_WARNING)
  }

  if (view.telnet?.enabled === true && isSubnetListEmpty(view.telnet.allowedSubnets)) {
    warnings.push(TELNET_SUBNETS_WARNING)
  }

  const sshAllowAll = allowAllSubnetsWarning('ssh', view.ssh?.allowedSubnets)
  if (sshAllowAll !== undefined) {
    warnings.push(sshAllowAll)
  }

  const telnetAllowAll = view.telnet?.enabled === true
    ? allowAllSubnetsWarning('telnet', view.telnet.allowedSubnets)
    : undefined
  if (telnetAllowAll !== undefined) {
    warnings.push(telnetAllowAll)
  }

  if (view.csp?.mode === 'off') {
    warnings.push(CSP_DISABLED_WARNING)
  } else if (view.csp?.mode === 'report-only') {
    warnings.push(CSP_NOT_ENFORCED_WARNING)
  }

  const weak = findWeakAlgorithms(view.ssh?.algorithms ?? {})
  if (weak.length > 0) {
    warnings.push(weakAlgorithmsWarning(weak))
  }

  const secret = view.session?.secret
  if (secret !== undefined && EXAMPLE_SESSION_SECRETS.has(secret.trim().toLowerCase())) {
    warnings.push(SESSION_SECRET_EXAMPLE_WARNING)
  }

  warnings.push(...sessionCookieWarnings(view))

  const origins = view.http?.origins ?? []
  if (view.csp?.mode === 'enforce' && origins.some((o) => o.includes('*'))) {
    warnings.push(CSP_CONNECT_WILDCARD_WARNING)
  }

  return warnings
}
