# Post-quantum readiness

NSA has advised an immediate move to post-quantum cryptography
([press release](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/)).
Its advisory, "Immediate Actions to Push Toward Post-Quantum" (PP-26-4956,
December 2026,
[PDF](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF)),
lists six actions. This page says where WebSSH2 stands on each, what you can
do today, and what is still missing.

**Our stance:** WebSSH2 negotiates the strongest algorithms both ends
support, falls back only as far as the server forces, and gives you the
controls to go further.

**In short:** the browser connection can be post-quantum today, at your
reverse proxy. The SSH connection can't yet: the `ssh2` library WebSSH2
uses has no ML-KEM key exchange
([#676](https://github.com/billchurch/webssh2/issues/676)). Until it does,
use the strongest classical algorithms and isolate what you can't upgrade.

## The threat: harvest now, decrypt later

An attacker can record encrypted traffic today and decrypt it once a
cryptographically relevant quantum computer exists. Such a computer breaks
the classical key exchange (ECDH, finite-field Diffie-Hellman) that
protects the session keys; with the keys, the whole recording opens.

A recorded WebSSH2 session is worth harvesting. It holds:

- the passwords users type, at the login prompt, at `sudo` and in
  keyboard-interactive prompts;
- everything the terminal shows: command output, file contents, secrets
  printed to the screen;
- files moved with SFTP.

## The two connections

A WebSSH2 session crosses two separately encrypted connections. Each needs
its own answer.

| Connection | Protocol | Who controls it | Post-quantum today? |
| --- | --- | --- | --- |
| Browser to reverse proxy | TLS (HTTPS and the WebSocket) | The operator's reverse proxy; WebSSH2 does not terminate TLS | **Yes**: TLS 1.3 with hybrid ML-KEM key exchange |
| WebSSH2 to SSH server | SSH | WebSSH2's `ssh.algorithms`, and what the SSH server offers | **No**: classical only; the strongest CNSA-approved options are `ecdh-sha2-nistp384` (P-384) and `diffie-hellman-group16/18-sha512` |

Between the reverse proxy and WebSSH2, traffic is plain HTTP; keep that hop
on the same host or a private network.

## 1. Inventory where cryptography is used

The advisory asks you to record, for each system, the algorithms it uses
for key establishment, signatures and certificates, and to flag those that
CNSA 2.0 or CNSA 1.0 don't approve (it names DSA, EdDSA, elliptic curves
other than P-384 or P-521, and deprecated Diffie-Hellman groups). The
Appendix's CNSA 1.0 table names P-384 only, which is why the `cnsa1` preset
leaves P-521 out. For WebSSH2:

| Fact | Value |
| --- | --- |
| Protocols | HTTPS and WebSocket (Socket.IO) from the browser, terminated at your reverse proxy; HTTP from the proxy to WebSSH2; SSH (and SFTP over it) from WebSSH2 to the target. Telnet, off by default, is unencrypted. |
| SSH library | `ssh2` 1.17.0, which has no ML-KEM key exchange |
| Algorithms WebSSH2 offers | The [default lists](../configuration/CONFIG-JSON.md#default-algorithm-lists), or the lists of your preset or `ssh.algorithms` setting. At startup, a `security_posture` warning (`reason: ssh_weak_algorithms_allowed`) names any SHA-1 or CBC algorithm they allow. |
| What each connection negotiated | Turn on `ssh.algorithmAudit` to log an `ssh_algorithms_negotiated` event per SSH handshake: key exchange, host key, cipher, MAC, compression and target. See [SSH Algorithm Audit](../configuration/CONFIG-JSON.md#ssh-algorithm-audit-sshalgorithmaudit) and the [event catalog](../logging.md#algorithm-events-opt-in). |
| Runtime in the Docker images | `node:22-alpine`, pinned by digest in the `Dockerfile`: Node.js 22.23.4 with OpenSSL 3.5.9 at the time of writing. The `linux/amd64` and `linux/arm64` images use the same base. |

```json
{
  "ssh": {
    "algorithmAudit": {
      "enabled": true,
      "profile": "cnsa1"
    }
  }
}
```

The runtime changes when the base image is updated. To check an image:

```bash
docker run --rm --entrypoint node ghcr.io/billchurch/webssh2:latest \
  -p 'process.versions.node + " OpenSSL " + process.versions.openssl'
```

Without Docker, the runtime is whatever Node.js you install (22 or later);
the same `node -p` command reports its versions.

## 2. Move TLS to TLS 1.3 with approved crypto profiles

This is the action WebSSH2 deployments can complete today. WebSSH2 runs
behind a TLS-terminating reverse proxy (see
[Running behind a reverse proxy](../../SECURITY.md#running-behind-a-reverse-proxy-httptrustproxy)),
so post-quantum TLS goes there. The advisory asks for TLS 1.3, post-quantum
settings where available, hybrid key exchange per RFC 10024 when a hybrid
is needed, and weaker curves and deprecated Diffie-Hellman groups removed.
Where TLS 1.3 isn't possible, the advisory accepts TLS 1.2 with CNSA 1.0;
both profiles below are TLS 1.3 only and refuse TLS 1.2 clients.

The [nginx example](../../examples/nginx/README.md#tls-profiles) ships two
tested profiles:

| | Profile 1: post-quantum, browser compatible | Profile 2: CNSA 2.0 |
| --- | --- | --- |
| File | `nginx.conf` (default) | `nginx-cnsa2.conf` |
| Protocol | TLS 1.3 only | TLS 1.3 only |
| Key exchange | `SecP384r1MLKEM1024`, `X25519MLKEM768`, `secp384r1` | `MLKEM1024` only |
| Cipher suites | AES-256-GCM, ChaCha20-Poly1305, AES-128-GCM | `TLS_AES_256_GCM_SHA384` only |
| Certificate | any | ML-DSA-87 |
| Browsers | Chrome, Edge, Firefox, Safari | none |

The trade-off: today's browsers offer only `X25519MLKEM768`, a hybrid of
X25519 and ML-KEM-768. It is post-quantum, but CNSA 2.0 requires
ML-KEM-1024. Profile 1 protects every browser session against harvest now,
decrypt later. Profile 2 follows the CNSA 2.0 TLS 1.3 profile, but no
current browser can connect to it, so it suits managed, non-browser clients
only.

Both need OpenSSL 3.5 or later in the proxy. Any reverse proxy built on it
can apply the same settings; the example's README has the directives, the
browser versions and how to check a deployment with `openssl s_client`.

## 3 and 4. Certificate authorities, certificates and PKI

WebSSH2 has no certificate authority or code signing of its own in the
connection path. The certificates that matter are yours:

- **The reverse proxy's TLS certificate.** CNSA 2.0 signs with ML-DSA-87
  (profile 2 above); browsers don't accept ML-DSA certificates yet, so
  profile 1 keeps a classical certificate. CNSA 1.0 allows ECDSA P-384, or
  RSA with at least a 3072-bit modulus.
- **The SSH servers' host keys.** WebSSH2 verifies them; it doesn't issue
  them. For CNSA 1.0, give servers an `ecdsa-sha2-nistp384` key, or an RSA
  key of at least 3072 bits used with `rsa-sha2-512`. `ssh-ed25519` is
  EdDSA, which CNSA doesn't approve. SSH has no post-quantum host key
  algorithm in `ssh2` yet.

## 5. Update software to enable PQC

- **Upgrade your SSH servers to OpenSSH 10 or later.** OpenSSH 10.0 makes
  the hybrid `mlkem768x25519-sha256` its default key exchange, so the
  servers' other SSH clients get post-quantum key exchange now, and WebSSH2
  can use it as soon as `ssh2` supports it.
- **Keep WebSSH2 up to date.** ML-KEM key exchange for SSH is tracked in
  [#676](https://github.com/billchurch/webssh2/issues/676); it needs `ssh2`
  to support it first.
- **Then restrict to the approved profile.** The advisory asks that, after
  an upgrade, a product use the approved profile exclusively rather than
  keep its defaults. For WebSSH2's SSH connections today, that profile is
  the `cnsa1` preset below.

## 6. Triage what can't be upgraded: isolate and detect

The SSH connection can't be post-quantum yet, so treat it as the
advisory's non-upgradable case: record it in your mitigation plan
(WebSSH2's SSH connections, classical key exchange, the path forward being
[#676](https://github.com/billchurch/webssh2/issues/676)), use CNSA 1.0
algorithms in the interim, isolate it, and watch for weak cryptography in
live traffic.

### Use the strongest classical algorithms

WebSSH2's default key exchange, cipher and MAC lists are ordered strongest
first: a server that offers `ecdh-sha2-nistp384` negotiates it, along with
`aes256-gcm@openssh.com` and SHA-512 MACs for non-AEAD ciphers. The
defaults put `ecdh-sha2-nistp521` second, so a server with P-521 but not
P-384 negotiates P-521, which CNSA 1.0 doesn't list; use `cnsa1` to rule it
out. SHA-1 and CBC come last and are used only when a
server offers nothing better. See
[Default algorithm lists](../configuration/CONFIG-JSON.md#default-algorithm-lists).

Two things the defaults don't do:

- **Host keys still prefer `ssh-ed25519`**, which CNSA does not approve.
  The host key order is unchanged so that a server with several host keys
  keeps presenting the key users have already accepted.
- **SHA-1 and CBC stay allowed**, so that older servers still connect (see
  [SECURITY.md](../../SECURITY.md#sha-1-and-cbc-algorithms-are-allowed-by-default)).

Two presets go further. Set one in `config.json`:

```json
{
  "ssh": {
    "algorithms": {
      "preset": "cnsa1"
    }
  }
}
```

or with an environment variable:

```bash
WEBSSH2_SSH_ALGORITHMS_PRESET=cnsa1
```

- **`cnsa1`** allows only CNSA 1.0 algorithms (the advisory's Appendix,
  Table II): `ecdh-sha2-nistp384`, `diffie-hellman-group16-sha512` and
  `diffie-hellman-group18-sha512` key exchange (3072-bit minimum, so no
  group14); `aes256-gcm@openssh.com` and `aes256-ctr`;
  `hmac-sha2-512-etm@openssh.com` and `hmac-sha2-512` (Table II names
  SHA-384, which SSH has no MAC for; SHA-512 is the closest); and
  `ecdsa-sha2-nistp384` and `rsa-sha2-512` host keys. A server that offers
  none of these in a category fails to connect, by design. The preset
  can't check an RSA host key's size; that is the server's to keep at 3072
  bits or more.
- **`strongest-first`** is the default with the host key list ordered
  strongest first too (`ecdsa-sha2-nistp384` and `rsa-sha2-512` first,
  `ssh-rsa` last). Every server that connects with the default still
  connects, but a server with several host keys may present a different
  one. Host key verification decides per host: for a host in the server
  store the gateway prefers the stored key types, and a key of a type the
  store (server or browser) doesn't hold for a known host is refused as a
  mismatch, not treated as unknown.

The `strict` preset is P-256 only, so it is not strict in CNSA terms; use
`cnsa1`. A per-category list set beside a preset overrides that category.
See [SSH Algorithm Presets](../configuration/CONFIG-JSON.md#ssh-algorithm-presets-sshalgorithmspreset)
and [ENVIRONMENT-VARIABLES.md](../configuration/ENVIRONMENT-VARIABLES.md#ssh-algorithms).

None of these is post-quantum. They make a recorded session as hard to
break as classical cryptography allows; they don't stop a quantum attack on
the key exchange.

### Isolate and restrict the traffic path

- **Isolate WebSSH2 and its targets.** Put WebSSH2 and the SSH servers it
  reaches on a network segment that untrusted hosts can't observe, so the
  SSH traffic doesn't cross networks where it could be recorded.
- **Restrict egress to the hosts you serve.** Set `ssh.allowedSubnets` to
  the narrowest CIDR ranges you need, and back it with network-level egress
  rules (see
  [SECURITY.md](../../SECURITY.md#no-target-host-restrictions-by-default)):

  ```bash
  WEBSSH2_SSH_ALLOWED_SUBNETS="10.0.0.0/8"
  ```

- **Verify host keys, and reject unknown ones.** Host key verification is
  off by default. Turn it on, pre-seed the server store with
  `npm run hostkeys` (`npm run hostkeys:prod` in the Docker image), and
  reject keys that aren't in it, so a
  man-in-the-middle can't stand in for a target:

  ```json
  {
    "ssh": {
      "hostKeyVerification": {
        "enabled": true,
        "mode": "server",
        "unknownKeyAction": "reject"
      }
    }
  }
  ```

  or `WEBSSH2_SSH_HOSTKEY_ENABLED=true`, `WEBSSH2_SSH_HOSTKEY_MODE=server`
  and `WEBSSH2_SSH_HOSTKEY_UNKNOWN_ACTION=reject`. See
  [Host Key Verification](../configuration/CONFIG-JSON.md#host-key-verification).

### Detect weak cryptography in live traffic

With `ssh.algorithmAudit` enabled and `profile` set to `cnsa1` (see
[action 1](#1-inventory-where-cryptography-is-used)), every SSH connection
that negotiates outside CNSA 1.0 logs `ssh_algorithms_negotiated` at `warn`
with `reason: algorithms_out_of_profile`, naming the categories in
`data.outOfProfile`. Send it to your SIEM through syslog to find the
targets to upgrade next. The audit only logs; to refuse those connections,
set the `cnsa1` preset.

## Roadmap

- [#673](https://github.com/billchurch/webssh2/issues/673) tracks
  post-quantum readiness as a whole.
- [#676](https://github.com/billchurch/webssh2/issues/676) tracks ML-KEM
  key exchange for SSH. It depends on the `ssh2` library: upstream
  [mscdex/ssh2#1471](https://github.com/mscdex/ssh2/pull/1471) adds
  `mlkem768x25519-sha256`. When `ssh2` supports ML-KEM, those methods go
  first in the `strongest-first` preset.

No dates are promised. Subscribe to
[#676](https://github.com/billchurch/webssh2/issues/676) for progress.
