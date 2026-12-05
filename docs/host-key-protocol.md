# Host Key Verification Socket Protocol Reference

## Overview

This document defines the Socket.IO event protocol used by WebSSH2 for SSH host key verification. It is intended for CLI client implementors, third-party client developers, and anyone building a custom frontend that connects to the WebSSH2 server over Socket.IO.

The host key verification subsystem allows the server and/or client to verify the identity of an SSH host before completing a connection. It supports three operational modes -- server-only, client-only, and hybrid -- each with distinct event flows described below.

**Source of truth**: `app/services/host-key/host-key-verifier.ts` (the flow)
and `app/services/host-key/host-key-decision.ts` (the per-host decision)

### Decisions are per host, not per key type

Each store holds keys per host, port and key type, but decides per host and
port:

- **trusted**: the store holds the presented key (same type, same key data).
- **mismatch**: the store holds at least one key for the host:port, but not
  the presented one. This includes a key of a type the store holds no key
  of: a host pinned with an Ed25519 key that presents an RSA key is a
  mismatch, not an unknown host.
- **unknown**: the store holds no key at all for the host:port.

Host names are compared without case, IPv6 brackets or a trailing dot. For a
host the server store has keys for, the gateway lists the host-key
algorithms of the stored key types first when it negotiates, so a server
that still has a stored key type presents that key.

## Events Reference

All events use the `hostkey:` namespace prefix. Event names correspond to the constants defined in `app/constants/socket-events.ts`.

### Server to Client Events

| Event | Constant | Payload | Description |
| ----- | -------- | ------- | ----------- |
| `hostkey:verify` | `HOSTKEY_VERIFY` | `HostKeyVerifyPayload` | Server requests the client to verify an unknown host key |
| `hostkey:verified` | `HOSTKEY_VERIFIED` | `HostKeyVerifiedPayload` | Key was verified successfully; connection proceeds |
| `hostkey:mismatch` | `HOSTKEY_MISMATCH` | `HostKeyMismatchPayload` | Presented key does not match stored key; connection refused |
| `hostkey:alert` | `HOSTKEY_ALERT` | `HostKeyAlertPayload` | Unknown key encountered; warning only, connection proceeds |
| `hostkey:rejected` | `HOSTKEY_REJECTED` | `HostKeyRejectedPayload` | Unknown key rejected by policy; connection refused |

### Client to Server Events

| Event | Constant | Payload | Description |
| ----- | -------- | ------- | ----------- |
| `hostkey:verify-response` | `HOSTKEY_VERIFY_RESPONSE` | `HostKeyVerifyResponse` | Client's verification decision in response to `hostkey:verify` |

## Payload Schemas

All payloads are JSON objects transmitted as the first argument to `socket.emit()` / received as the first argument to the event handler.

### HostKeyVerifyPayload

Sent by the server with `hostkey:verify` when the client must decide whether to trust an unknown host key.

```typescript
interface HostKeyVerifyPayload {
  /** Hostname or IP of the SSH server */
  host: string
  /** Port number of the SSH server */
  port: number
  /** SSH key algorithm (e.g., "ssh-ed25519", "ssh-rsa", "ecdsa-sha2-nistp256") */
  algorithm: string
  /** SHA-256 fingerprint in "SHA256:<base64>" format */
  fingerprint: string
  /** Full public key, base64-encoded */
  key: string
}
```

### HostKeyVerifiedPayload

Sent by the server with `hostkey:verified` after a key has been accepted (by either the server store or the client).

```typescript
interface HostKeyVerifiedPayload {
  host: string
  port: number
  algorithm: string
  /** SHA-256 fingerprint of the verified key */
  fingerprint: string
  /** Which store confirmed the key */
  source: 'server' | 'client'
}
```

### HostKeyMismatchPayload

Sent by the server with `hostkey:mismatch` when the presented key does not match the key on file. The connection is always refused.

```typescript
interface HostKeyMismatchPayload {
  host: string
  port: number
  algorithm: string
  /** Fingerprint of the key presented by the remote SSH server */
  presentedFingerprint: string
  /** Fingerprint of the previously stored key, or "unknown" if unavailable */
  storedFingerprint: string
  /** Which store detected the mismatch */
  source: 'server' | 'client'
  /**
   * Algorithm of the stored key that storedFingerprint belongs to. Sent by
   * the server since releases after 6.4.0; differs from `algorithm` when the
   * host presented a key of a type the store holds no key of.
   */
  storedAlgorithm?: string
}
```

### HostKeyAlertPayload

Sent by the server with `hostkey:alert` when the key is unknown, the client store is disabled, and the server is configured with `unknownKeyAction: 'alert'`. This is informational only -- the connection proceeds.

```typescript
interface HostKeyAlertPayload {
  host: string
  port: number
  algorithm: string
  /** SHA-256 fingerprint of the unknown key */
  fingerprint: string
}
```

### HostKeyRejectedPayload

Sent by the server with `hostkey:rejected` when the host is unknown and the server is configured with `unknownKeyAction: 'reject'`: at once when the client store is disabled, or after the client answered `accept` to `hostkey:verify` when it is enabled. The connection is refused.

```typescript
interface HostKeyRejectedPayload {
  host: string
  port: number
  algorithm: string
  /** SHA-256 fingerprint of the rejected key */
  fingerprint: string
}
```

### HostKeyVerifyResponse

Sent by the client with `hostkey:verify-response` in reply to a `hostkey:verify` prompt.

```typescript
interface HostKeyVerifyResponse {
  /** Client's verification decision */
  action: 'trusted' | 'accept' | 'reject'
}
```

**Action values:**

| Value | Meaning |
| ----- | ------- |
| `trusted` | The key was already in the client's local key store |
| `accept` | The key was unknown but the user chose to trust it |
| `reject` | The user declined to trust the key |

## Sequence Diagrams

### Server-Only Mode

Server store is enabled; client store is disabled. `unknownKeyAction`
applies to a host the server store has no key for (see
[Verification Flow](#verification-flow)).

#### Key Found (Trusted)

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: lookup(host, port, algo) → trusted
    WS->>C: hostkey:verified { source: 'server' }
    WS->>SSH: verify(true)
    Note over SSH,C: SSH session continues
```

#### Key Mismatch

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: lookup(host, port, algo) → mismatch
    WS->>C: hostkey:mismatch { presentedFP, storedFP, source: 'server' }
    WS->>SSH: verify(false)
    Note over SSH,C: Connection refused
```

#### Key Unknown (unknownKeyAction: 'alert')

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: lookup(host, port, algo) → unknown
    WS->>C: hostkey:alert { fingerprint }
    WS->>SSH: verify(true)
    Note over SSH,C: SSH session continues (with warning)
```

#### Key Unknown (unknownKeyAction: 'reject')

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: lookup(host, port, algo) → unknown
    WS->>C: hostkey:rejected { fingerprint }
    WS->>SSH: verify(false)
    Note over SSH,C: Connection refused
```

#### Key Unknown (unknownKeyAction: 'prompt')

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: lookup(host, port, algo) → unknown
    WS->>C: hostkey:verify { host, port, algo, fingerprint, key }
    C->>WS: hostkey:verify-response { action }

    alt action = accept or trusted
        WS->>C: hostkey:verified { source: 'client' }
        WS->>SSH: verify(true)
    else action = reject or timeout
        WS->>SSH: verify(false)
    end
```

### Client-Only Mode

Server store is disabled; client store is enabled. The server sends every
key to the client. The browser answers `trusted` for a key it holds, and
shows a mismatch (answering `reject`) when it holds other keys for the host,
whatever their type. For a host it holds no key for, it prompts the user,
unless `unknownKeyAction` is `'reject'`: then it answers `reject` without a
prompt, and the server refuses an `accept` anyway (`hostkey:rejected`).

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    Note over WS: No server store
    WS->>C: hostkey:verify { host, port, algo, fingerprint, key }
    C->>C: Check local key store

    alt Key found in client store
        C->>WS: hostkey:verify-response { action: 'trusted' }
        WS->>C: hostkey:verified { source: 'client' }
        WS->>SSH: verify(true)
        Note over SSH,C: SSH session continues
    else Key unknown — user prompted
        C->>WS: hostkey:verify-response { action: 'accept' }
        WS->>C: hostkey:verified { source: 'client' }
        WS->>SSH: verify(true)
        Note over SSH,C: SSH session continues
    end
```

### Hybrid Mode

Server store is checked first. If the key is unknown on the server, the client is consulted.

#### Server Found (Trusted)

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: server lookup → trusted
    WS->>C: hostkey:verified { source: 'server' }
    WS->>SSH: verify(true)
    Note over SSH,C: SSH session continues
```

No client interaction is needed when the server store recognizes the key.

#### Server Mismatch

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: server lookup → mismatch
    WS->>C: hostkey:mismatch { presentedFP, storedFP }
    WS->>SSH: verify(false)
    Note over SSH,C: Connection refused
```

A server-side mismatch is always fatal. The client is not consulted. A
host the server store has any key for never falls through to the client.

#### Server Unknown, Falls Through to Client

A host the server store has no key for goes to the client. The client
answers `trusted` if its own store has the key, `reject` (with its mismatch
modal) if its store has other keys for the host, and otherwise prompts the
user. With `unknownKeyAction: 'reject'` the server honours only `trusted`:
an `accept` is refused with `hostkey:rejected`.

```mermaid
sequenceDiagram
    participant SSH as SSH Server
    participant WS as WebSSH2 Server
    participant C as Client

    SSH->>WS: host key
    WS->>WS: server lookup → unknown
    WS->>C: hostkey:verify { host, port, algo, fingerprint, key }
    C->>WS: hostkey:verify-response { action }

    alt action = trusted, or accept with unknownKeyAction prompt/alert
        WS->>C: hostkey:verified { source: 'client' }
        WS->>SSH: verify(true)
    else action = accept with unknownKeyAction reject
        WS->>C: hostkey:rejected { fingerprint }
        WS->>SSH: verify(false)
    else action = reject or timeout
        WS->>SSH: verify(false)
    end
```

## Verification Flow

The server executes the following decision tree when an SSH host key is received. This matches the logic in `createHostKeyVerifier()`.

```mermaid
flowchart TD
    A[Host key received] --> B{Feature enabled?}
    B -- No --> C["verify(true)<br/>No events emitted"]
    B -- Yes --> D{Server store enabled?}

    D -- Yes --> E[Server lookup]
    E --> F{"Result (per host:port)"}
    F -- trusted --> G["Emit hostkey:verified<br/>verify(true)"]
    F -- "mismatch (any stored key, none matches)" --> H["Emit hostkey:mismatch<br/>verify(false)"]
    F -- "unknown (no key for host:port)" --> I{Client store enabled?}

    D -- No --> I

    I -- Yes --> J["Emit hostkey:verify<br/>Await client response"]
    J --> K{Client response}
    K -- trusted --> L["Emit hostkey:verified<br/>verify(true)"]
    K -- accept --> R{"unknownKeyAction = reject<br/>and client store enabled?"}
    R -- No --> L
    R -- Yes --> P
    K -- reject --> M["verify(false)"]
    K -- timeout --> M

    I -- No --> N{unknownKeyAction}
    N -- alert --> O["Emit hostkey:alert<br/>verify(true)"]
    N -- reject --> P["Emit hostkey:rejected<br/>verify(false)"]
    N -- prompt --> J
```

**Key rules:**

1. A server-side mismatch is always fatal. The client is never consulted. A key of a type the server store holds no key of, for a host it holds keys for, is a mismatch.
2. `hostkey:verify` is sent only when the server store has no key for the host:port (or is disabled), and then either the client store is enabled or `unknownKeyAction` is `'prompt'`.
3. With the client store disabled, `unknownKeyAction` decides at once. With the client store enabled (`hybrid` and `client` modes), the client is asked first; `'reject'` then refuses an `accept` (`hostkey:rejected`), and `'alert'` behaves like `'prompt'`. A `trusted` answer is the browser's claim that its own store holds the key; the server cannot check it, so to enforce `'reject'` centrally, disable the client store.
4. `'trusted'` and (unless `unknownKeyAction` is `'reject'` with the client store enabled) `'accept'` both result in `verify(true)` and a `hostkey:verified` event with `source: 'client'`.
5. A `'reject'` response results in `verify(false)` with no additional events emitted to the client.

## Timeout Behavior

When the server emits `hostkey:verify` and awaits a client response, a timeout governs how long the server will wait.

| Parameter | Default | Description |
| --------- | ------- | ----------- |
| `timeout` | 30000 ms (30 seconds) | Maximum time to wait for `hostkey:verify-response` |

**When the timeout fires:**

1. The `hostkey:verify-response` listener is removed from the socket.
2. `verify(false)` is called, refusing the connection.
3. No additional events are emitted to the client.

The timeout is passed as the `timeout` option to `createHostKeyVerifier()`. It can be configured per-connection.

**Important**: If the client sends a response after the timeout has already fired, the response is silently ignored because the listener has been removed (via `socket.removeListener`). The SSH connection will have already been refused.

**When the connection ends first:** the SSH connection has its own
`ssh.readyTimeout` (20 seconds by default), which can expire while the
prompt is still open; the connection can also close or fail for other
reasons. The pending prompt is then dropped: its timer and listeners are
removed and the server never answers the SSH library for that connection.
A response or disconnect that arrives later is ignored. Every answer to the
SSH library is given at most once.

## Client Implementation Notes

### Handling Each Event

**`hostkey:verify`** -- The client must respond with `hostkey:verify-response` within the timeout window (default 30 seconds). This is the only event that requires a client response. The client should:

1. Check its local key store for every key it holds for `host:port` (not only keys of the presented algorithm).
2. If it holds the presented key, respond with `{ action: 'trusted' }`.
3. If it holds any other key for the host:port, of the same type or another, treat it as a mismatch: warn the user and respond with `{ action: 'reject' }`. Do not prompt.
4. If it holds no key for the host:port, and the server's `unknownKeyAction` (from the `permissions` event) is `'reject'`, respond with `{ action: 'reject' }`. Otherwise display the fingerprint to the user and prompt for a decision:
   - User accepts: respond with `{ action: 'accept' }` and optionally save the key.
   - User declines: respond with `{ action: 'reject' }`.

**`hostkey:verified`** -- Informational. The key has been accepted and the SSH connection will proceed. The client may display a confirmation message, log the event, or silently continue. The `source` field indicates whether the server or client store was authoritative.

**`hostkey:mismatch`** -- The connection has already been refused by the server. The client should display a prominent warning to the user, including both the `presentedFingerprint` and `storedFingerprint`. This is a potential man-in-the-middle indicator.

**`hostkey:alert`** -- Informational warning. The key is unknown but the server allowed the connection (client store disabled and `unknownKeyAction: 'alert'`). The client may display a notice or log the fingerprint. No response is required.

**`hostkey:rejected`** -- The connection has been refused because the key is unknown and server policy does not allow unknown keys (`unknownKeyAction: 'reject'`). The client should display an appropriate error.

### Action Values Summary

| Action | When to Send | Effect |
| ------ | ------------ | ------ |
| `trusted` | Key is already in the client's local key store and matches | Connection proceeds |
| `accept` | Key was unknown, user chose to trust it | Connection proceeds |
| `reject` | Key was unknown or mismatched, user declined | Connection refused |

### State Reset

All host key verification state is scoped to a single SSH connection attempt. On socket disconnect, the server cleans up any pending timeouts and listeners. The client should reset any in-progress verification UI on disconnect.

### Fingerprint Format

Fingerprints are SHA-256 hashes in `SHA256:<base64>` format, matching the convention used by OpenSSH. For example:

```text
SHA256:jMn3j6dsf7...base64...
```

This is computed from the raw public key bytes (decoded from base64), hashed with SHA-256, then re-encoded as base64.

## CLI Implementation Notes (Future Reference)

These are recommendations for building a command-line client that participates in the host key verification protocol.

### Suggested Key Store

Use `~/.ssh/known_hosts` in native OpenSSH format. This provides:

- Compatibility with existing SSH tooling (`ssh`, `ssh-keygen`, `scp`)
- No additional file management for users who already use SSH
- Established file format with broad library support

If OpenSSH format is impractical, a JSON-based store keyed by `host:port:algorithm` is acceptable, as long as lookups decide per `host:port` (a presented key that matches none of the host's keys is a mismatch, whatever its type).

### Interactive vs Batch Mode

| Mode | Behavior |
| ---- | -------- |
| **Interactive** | Prompt the user on `hostkey:verify`, display fingerprint, wait for yes/no |
| **Batch** | Apply policy without user interaction; fail-closed by default |

In interactive mode, display output similar to OpenSSH:

```text
The authenticity of host 'server1.example.com (192.168.1.10)' can't be established.
ssh-ed25519 key fingerprint is SHA256:jMn3j6dsf7...
Are you sure you want to continue connecting (yes/no)?
```

### Suggested CLI Flags

| Flag | Description | Default |
| ---- | ----------- | ------- |
| `--known-hosts <path>` | Path to known_hosts file | `~/.ssh/known_hosts` |
| `--accept-unknown` | Automatically accept unknown keys (respond `'accept'`); useful for scripting but insecure | Off |
| `--fingerprint <fp>` | Expect a specific fingerprint; respond `'trusted'` if it matches, `'reject'` otherwise | None |
| `--strict-host-keys` | Reject unknown keys (respond `'reject'`); equivalent to `StrictHostKeyChecking=yes` | Off |

### Batch Mode Policy

When no interactive terminal is available, the CLI should:

1. Check `--fingerprint` if provided. Respond `'trusted'` on match, `'reject'` on mismatch.
2. Check `--known-hosts` store. Respond `'trusted'` if found and matching.
3. If `--accept-unknown` is set, respond `'accept'`.
4. Otherwise, respond `'reject'` (fail-closed).

### Exit Codes

| Code | Meaning |
| ---- | ------- |
| 0 | Connection succeeded |
| 1 | General error |
| 2 | Host key verification failed (mismatch or rejected) |

### Mismatch Handling

On `hostkey:mismatch`, the CLI should print a prominent warning to stderr and exit with code 2, similar to OpenSSH:

```text
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!
@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
Host key for server1.example.com:22 has changed!
Stored:    SHA256:abc123...
Presented: SHA256:xyz789...
Host key verification failed.
```
