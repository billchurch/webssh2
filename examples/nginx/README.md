# WebSSH2 + LinuxServer Nginx Example

This folder demonstrates how to front the published `ghcr.io/billchurch/webssh2` container with LinuxServer.io's hardened Nginx image. WebSSH2 does not terminate TLS itself; this proxy does, with one of two post-quantum TLS profiles (see [TLS profiles](#tls-profiles)). It is intended for local testing on `https://localhost`. No TLS key ships with it: the stack generates its own self-signed pairs the first time it starts, so every checkout has different keys.

## Contents

- `docker-compose.yml` — three services on a private bridge network (`172.29.88.0/24`): `certgen` (a one-shot init that creates the TLS pairs that are missing), `webssh2`, and `nginx`, which starts once `certgen` has finished and has the fixed address `172.29.88.10`. `NGINX_CONF` picks the TLS profile.
- `nginx.conf` — profile 1, **post-quantum, browser compatible** (the default): the proxy's virtual host. It terminates TLS, enables HTTP/1.1 + WebSocket upgrades, and forwards requests to the WebSSH2 container listening on port `2222`.
- `nginx-cnsa2.conf` — profile 2, **CNSA 2.0**, for managed clients only. The same proxy with the TLS settings of the CNSA 2.0 TLS 1.3 profile.
- `gen-cert.sh` — writes three self-signed pairs for `localhost` (SAN entries for `localhost` and `127.0.0.1`, valid for 365 days) to `certs/`:

  | Files | Key | Used by |
  | --- | --- | --- |
  | `fullchain.pem`, `privkey.pem` | RSA 2048 | `nginx.conf` |
  | `mldsa87-fullchain.pem`, `mldsa87-privkey.pem` | ML-DSA-87 | `nginx-cnsa2.conf` |
  | `ecdsa-p384-fullchain.pem`, `ecdsa-p384-privkey.pem` | ECDSA P-384 | `nginx-cnsa2.conf`'s transition option |

  Each certificate is a leaf (`CA:FALSE`), never a CA. The script writes a pair only when both of its files are missing, and stops with an error if only one of them exists, so it never replaces a certificate you put there. ML-DSA needs OpenSSL 3.5 or later; with an older `openssl` (such as macOS's LibreSSL) the script skips the ML-DSA-87 pair and says so.
- `certs/` — where the generated pairs live. Git ignores everything in it (and any `*.pem` in this folder), so no key is ever committed.

## Prerequisites

- Docker Engine 24+ with Compose V2 (`docker compose`) enabled.
- A recent clone of this repository to provide the example files.
- Optional: add the generated `certs/fullchain.pem` to your local trust store to avoid browser warnings when testing. Remove it from the trust store when you are done; anyone who can read `certs/privkey.pem` can impersonate `localhost` to that machine.

## Running the stack

```bash
cd examples/nginx
# stop any prior stack so bind mounts refresh
docker compose down
# generate the TLS pairs (first run only), then launch WebSSH2 + Nginx
PUID=$(id -u) PGID=$(id -g) docker compose up -d
```

That starts profile 1. To start the CNSA 2.0 profile instead:

```bash
NGINX_CONF=nginx-cnsa2.conf PUID=$(id -u) PGID=$(id -g) docker compose up -d
```

On the first run the `certgen` service prints `gen-cert: wrote a new self-signed … pair for localhost` for each pair; on later runs it leaves the existing pairs alone. It uses the `openssl` already in the Nginx image and needs no network access.

The `PUID`/`PGID` variables default to `1000`. Set them on the CLI (as shown) so the generated files belong to your user. On Linux this matters: `certgen` runs as `PUID:PGID`, and if that user can't write to `certs/` it fails and `nginx` doesn't start. After the containers are healthy, browse to `https://localhost/ssh`. Because TLS is self-signed, accept the warning or import `certs/fullchain.pem` into your trust store. To check the chain from the command line:

```bash
curl --cacert certs/fullchain.pem https://localhost/ssh
```

That needs a `curl` built against OpenSSL 3.5 or later (see [Checking a deployment](#checking-a-deployment)); macOS's system `curl` can't connect to either profile.

If you have `openssl` on the host, you can run `./gen-cert.sh` yourself instead; the compose stack then uses those pairs.

## TLS profiles

Both profiles answer [NSA's December 2026 advisory](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF) (PP-26-4956), action 2: move TLS services to TLS 1.3 with approved crypto profiles.

| | Profile 1: post-quantum, browser compatible | Profile 2: CNSA 2.0 |
| --- | --- | --- |
| File | `nginx.conf` (default) | `nginx-cnsa2.conf` |
| Protocol | TLS 1.3 only | TLS 1.3 only |
| Key exchange groups, in order | `SecP384r1MLKEM1024`, `X25519MLKEM768`, `secp384r1` | `MLKEM1024` only |
| Cipher suites | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256` | `TLS_AES_256_GCM_SHA384` only |
| Certificate | any (the demo's is RSA 2048) | ML-DSA-87 (option: also ECDSA P-384, see below) |
| Browsers | Chrome, Edge, Firefox, Safari | none |
| Who it is for | anyone reaching WebSSH2 with a browser | managed, non-browser clients that must meet CNSA 2.0 |

### Profile 1: post-quantum, browser compatible

The recommended default. Key exchange is hybrid: a classical elliptic-curve exchange and ML-KEM together, defined for TLS 1.3 by [RFC 10024](https://www.rfc-editor.org/rfc/rfc10024.html). A recorded session stays safe unless both are broken, so it protects against "harvest now, decrypt later".

```nginx
ssl_protocols TLSv1.3;
ssl_prefer_server_ciphers on;
ssl_ecdh_curve SecP384r1MLKEM1024/X25519MLKEM768/secp384r1;
ssl_conf_command Ciphersuites TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256;
```

- `SecP384r1MLKEM1024` (P-384 + ML-KEM-1024) comes first, for clients that support it, such as OpenSSL 3.5.
- `X25519MLKEM768` (X25519 + ML-KEM-768) is what browsers offer today. CNSA 2.0 does not approve ML-KEM-768, which is why it is second.
- `secp384r1` is the classical fallback for clients without ML-KEM.
- The `/` separators (OpenSSL 3.5 syntax) make each group its own preference tier: a client that supports `SecP384r1MLKEM1024` gets it, even when it sent an `X25519MLKEM768` key share first and the server has to ask again (a HelloRetryRequest). With `:` instead, OpenSSL takes the client's key share to save that round trip.
- Every other group is left out: classical-only X25519 and P-256 (`secp384r1` is the one classical fallback), P-521, the finite-field `ffdhe` groups, brainpool, and the ML-KEM-512 and ML-KEM-768 groups no client needs. A client that offers only those is refused, as is any TLS 1.2 client.

Browser support for `X25519MLKEM768`, checked December 2026:

- **Chrome** offers it from Chrome 131 (November 2024), replacing the draft Kyber codepoint ([Google Security Blog](https://security.googleblog.com/2024/09/a-new-path-for-kyber-on-web.html)). Edge is built on Chromium. Chromium 151 negotiated `X25519MLKEM768` with this profile in testing, for the page and for the WebSocket.
- **Firefox** added it (as `mlkem768x25519`) in Firefox 132 ([release notes](https://www.firefox.com/en-US/firefox/132.0/releasenotes/)), and for HTTP/3 in Firefox 135 ([release notes](https://www.firefox.com/en-US/firefox/135.0/releasenotes/)).
- **Safari** and the rest of Apple's TLS stack advertise it in iOS, iPadOS, macOS and visionOS 26 ([Apple support](https://support.apple.com/en-us/122756)).
- No browser offers `SecP384r1MLKEM1024` or `MLKEM1024`.

### Profile 2: CNSA 2.0

For managed clients only. It follows the CNSA 2.0 TLS 1.3 profile, [draft-becker-cnsa2-tls-profile-06](https://datatracker.ietf.org/doc/draft-becker-cnsa2-tls-profile/) (October 2026, an individual submission by NSA authors, sent to the RFC Editor). That profile allows only ML-KEM-1024 for key establishment (§7.2), only `TLS_AES_256_GCM_SHA384` (§7.1), only ML-DSA-87 signatures, in the certificate and the handshake (§8), no TLS version before 1.3 (§6), and no 0-RTT data (§12).

```nginx
ssl_certificate     /certs/mldsa87-fullchain.pem;
ssl_certificate_key /certs/mldsa87-privkey.pem;
ssl_protocols TLSv1.3;
ssl_prefer_server_ciphers on;
ssl_ecdh_curve MLKEM1024;
ssl_conf_command Ciphersuites TLS_AES_256_GCM_SHA384;
ssl_conf_command SignatureAlgorithms mldsa87;
```

The profile names pure `MLKEM1024`, not the hybrid `SecP384r1MLKEM1024`, so the hybrid is not offered here. nginx leaves 0-RTT off unless `ssl_early_data` is on.

**Current browsers can't connect to this profile.** None of them offers `MLKEM1024` or accepts ML-DSA certificates; Chromium 151 fails with `ERR_SSL_VERSION_OR_CIPHER_MISMATCH`. Clients that can connect include those built on OpenSSL 3.5 or later, such as `openssl s_client` and `curl`, set to offer the group (`openssl s_client -groups MLKEM1024`, `curl --curves MLKEM1024`). Check any other client for `MLKEM1024` and ML-DSA-87 support before you rely on it.

**Transition option, not CNSA 2.0 compliant.** A client that has ML-KEM-1024 but not ML-DSA yet can be served a P-384 ECDSA certificate instead (CNSA 1.0's signature algorithm). The commented lines in `nginx-cnsa2.conf` do this: nginx then holds both certificates and sends the ML-DSA-87 one to clients that ask for it, the ECDSA one to the rest. The key exchange and cipher stay as above.

### Versions

- **OpenSSL 3.5 or later** for the ML-KEM groups and ML-DSA, and nginx built against it. `ssl_ecdh_curve` passes the group list to OpenSSL, so nginx itself needs nothing new (1.19.4+ for `ssl_conf_command`).
- The pinned image, `ghcr.io/linuxserver/nginx:1.30.8-r0-ls387`, is nginx 1.30.8 built with OpenSSL 3.5.9 (`nginx -V`). When you bump the image (see below), check both again:

  ```bash
  docker run --rm --entrypoint sh ghcr.io/linuxserver/nginx:<tag>@sha256:<digest> -c \
    'nginx -V 2>&1 | grep OpenSSL; openssl list -kem-algorithms; openssl list -tls-groups'
  ```

  OpenSSL 3.5 lists `MLKEM1024`, `X25519MLKEM768` and `SecP384r1MLKEM1024`. Earlier post-quantum builds (such as OpenSSL 3.x with the oqs-provider) used other names and draft codepoints, so use the names your `openssl list -tls-groups` prints, and make sure they are the RFC 10024 groups.

### HSTS

Both files carry an HSTS header line, commented out. On `localhost` it would make the browser force HTTPS on every port of `localhost` for two years. **For a real domain, turn it on** once HTTPS works there:

```nginx
proxy_hide_header Strict-Transport-Security;
add_header Strict-Transport-Security "max-age=63072000" always;
```

HSTS is part of WebSSH2's protection against session fixation, not just a hardening extra. `SECURITY.md` ("Behind an HTTPS reverse proxy", and "Planted session with credentials") counts on HTTPS with HSTS enabled at the proxy: a network attacker who can get the browser to load the gateway over plain HTTP can plant a session cookie there, and HSTS is what keeps the browser off plain HTTP after its first visit.

WebSSH2 sends its own HSTS header (one year, `includeSubDomains`) on requests it knows came over HTTPS, which it does once it trusts the proxy (see [Client addresses](#client-addresses-and-webssh2_http_trust_proxy)). `proxy_hide_header` drops that header, so on `localhost` the browser gets no HSTS at all, and with the `add_header` line on it gets exactly one, the proxy's. **With `proxy_hide_header` alone, a real domain gets no HSTS at all**, so don't copy one line without the other. Keep `proxy_hide_header` when you uncomment `add_header`, or browsers get two headers and use only the first. If you would rather rely on WebSSH2's header, remove both lines instead.

## Client addresses and `WEBSSH2_HTTP_TRUST_PROXY`

nginx connects to WebSSH2 itself, so without more configuration WebSSH2 sees nginx's address on every request and socket: the client address in its logs is the proxy's, and per-client limits (such as the `POST /ssh/csp-report` throttle) count every browser together. nginx passes the browser's address in `X-Forwarded-For` (and the scheme in `X-Forwarded-Proto`), but WebSSH2 ignores those headers unless it trusts the peer that sent them.

`docker-compose.yml` therefore gives nginx a fixed address on the compose network and trusts exactly that address:

```yaml
WEBSSH2_HTTP_TRUST_PROXY: 172.29.88.10
```

With it, WebSSH2 logs the browser's address, keys its per-client limits on it, and treats requests that nginx forwarded as HTTPS as secure (a `Secure` session cookie, the strict CSP variant, an `https://` socket URL and HSTS, see above). To check, browse to `https://localhost/ssh`, try a login, and look at the `client_ip` field of the `session_init` and `auth_attempt` lines in `docker compose logs webssh2`: it shows your browser's address as nginx received it, not nginx's own `172.29.88.10`. (Through Docker's published port, that can be an address of Docker's own network rather than your machine's LAN address; a client elsewhere on your network shows its own.) WebSSH2 6.4.0 and later apply this setting to socket logs as well as HTTP requests.

For your own deployment:

- **Trust only the proxy's own address** (or addresses, or its network as a CIDR range). Don't use `true` or a hop count: anyone who can reach WebSSH2 without going through the proxy could then send their own `X-Forwarded-For` and `X-Forwarded-Proto`, choose the address WebSSH2 logs and rate-limits by, and make plain HTTP look like HTTPS. In this example only nginx publishes a port, so WebSSH2 can't be reached around it.
- **If `172.29.88.0/24` clashes** with a network on your host, change the subnet, nginx's `ipv4_address` and `WEBSSH2_HTTP_TRUST_PROXY` together. If you'd rather not pin an address, trusting the whole compose network (`WEBSSH2_HTTP_TRUST_PROXY: 172.29.88.0/24`) also works here, because only nginx and WebSSH2 are on it.
- nginx must **overwrite** `X-Forwarded-Proto`, as `proxy_set_header X-Forwarded-Proto $scheme` does here.

See [Running behind a reverse proxy](../../docs/configuration/CONFIG-JSON.md#running-behind-a-reverse-proxy-httptrustproxy) for every accepted value.

## Checking a deployment

Use `openssl s_client` from OpenSSL 3.5 or later; the nginx image has one. Against this stack, run it on the compose network (`nginx_webssh` with the default project name):

```bash
docker run --rm --network nginx_webssh --entrypoint sh \
  ghcr.io/linuxserver/nginx:1.30.8-r0-ls387@sha256:0b57538c31292eb86ad19e7e4212ea105052b00342d63c069abdde8f3e0c8e57 -c \
  'echo | openssl s_client -connect webssh2-proxy:443 -groups X25519MLKEM768 2>&1 |
   grep -E "^Negotiated TLS1.3 group|^New,|^Peer signature type"'
```

For your own host, use `-connect your-host:443 -servername your-host`. Useful checks:

| Command | Profile 1 | Profile 2 |
| --- | --- | --- |
| `-groups X25519MLKEM768` (a browser) | `X25519MLKEM768` | refused |
| `-groups X25519MLKEM768:SecP384r1MLKEM1024` | `SecP384r1MLKEM1024` | refused |
| `-groups x25519:secp256r1:secp384r1` (classical only) | `secp384r1` (`Peer Temp Key`) | refused |
| `-groups x25519:secp256r1` | refused | refused |
| `-groups MLKEM1024 -sigalgs mldsa87` | refused | `MLKEM1024`, `mldsa87`, `TLS_AES_256_GCM_SHA384` |
| `-groups MLKEM1024 -ciphersuites TLS_AES_128_GCM_SHA256` | refused | refused |
| `-groups MLKEM1024 -sigalgs ecdsa_secp384r1_sha384` | refused | refused (accepted with the transition option) |
| `-tls1_2` | refused | refused |

A refusal shows as `alert handshake failure` (or `alert protocol version` for TLS 1.2) and `Cipher is (NONE)`.

In a browser, Chrome's DevTools **Security** panel shows the connection's key exchange group (`X25519MLKEM768`). `chrome://net-export` records it for every connection, including the WebSocket, as `key_exchange_group` 4588 (0x11EC).

## Customization tips

- **Certificates**: To use real certificates, put them in `certs/` under the names the profile's config uses (`fullchain.pem` and `privkey.pem` for profile 1); `certgen` keeps any pair it finds. To get fresh self-signed pairs, for example after the generated ones expire (after 365 days), delete the files and start the stack again. Never commit a private key.
- **Origins**: Update `WEBSSH2_HTTP_ORIGINS` in `docker-compose.yml` so it matches the external scheme/host exactly (`https://your-domain.example`).
- **Trusted proxies**: `WEBSSH2_HTTP_TRUST_PROXY` lists the proxies WebSSH2 accepts `X-Forwarded-*` headers from (see [Client addresses](#client-addresses-and-webssh2_http_trust_proxy)). Don't put nginx in `WEBSSH2_SSO_TRUSTED_PROXIES`: that list is for proxies that make their own credential POSTs, and with SSO on every request from a listed address skips the CSRF origin check, which for nginx means every browser's (see [SSO](../../docs/features/SSO.md#configuration-options)). This example leaves it unset.
- **Ports**: Change the `ports` mapping under the `nginx` service if you need to expose a different host port (e.g., `8443:443`), and add that port to `WEBSSH2_HTTP_ORIGINS` (`https://localhost:8443`).
- **Nginx image version**: Both `certgen` and `nginx` use the same LinuxServer image, pinned as `tag@sha256:digest` so every run gets exactly the image that was tested (currently `1.30.8-r0-ls387`, with OpenSSL 3.5.9). To bump the nginx image:
  1. Pick a release from [linuxserver/docker-nginx releases](https://github.com/linuxserver/docker-nginx/releases) that is at least 7 days old (this repository's supply-chain quarantine).
  2. Get its multi-arch digest from the registry: `docker buildx imagetools inspect ghcr.io/linuxserver/nginx:<tag>` (the `Digest:` line of the index).
  3. Check its nginx and OpenSSL versions and group names (see [Versions](#versions)).
  4. Replace the `image:` line of **both** services with `ghcr.io/linuxserver/nginx:<tag>@sha256:<digest>`, then run `docker compose pull && docker compose up -d` and check `https://localhost/ssh` and the `s_client` checks above.
- **WebSSH2 image version**: The `webssh2` service pins the latest WebSSH2 release by digest (currently `6.4.1`). WebSSH2's own releases don't wait out the 7-day quarantine, so move to each new [release](https://github.com/billchurch/webssh2/releases) when it ships: get the index digest with `docker buildx imagetools inspect ghcr.io/billchurch/webssh2:<version>` and replace the `image:` line with `ghcr.io/billchurch/webssh2:<version>@sha256:<digest>`.

## Earlier versions of this example

Until December 2026 this folder shipped a fixed `fullchain.pem` / `privkey.pem` pair. That key was published with the repository and is withdrawn; see `SECURITY.md`. Its certificate was a CA certificate: if you ever added it to a trust store, remove it (SHA-256 fingerprint `1C:1F:84:BD:…:53:E2:58:36`). If you still use those files anywhere, delete them and let the stack generate a new pair.

The example also used to accept TLS 1.2 and nginx's default groups. Both profiles now require TLS 1.3, so clients without it can no longer connect.

## Tear down

Stop and remove the containers when finished:

```bash
docker compose down
```

Volumes are not persisted, but the generated pairs stay in `certs/` for the next run.
