# Docker Setup Guide

[← Back to Getting Started](../getting-started/) | [← Back to Documentation](../)

## Quick Start

```bash
docker run --rm -p 2222:2222 ghcr.io/billchurch/webssh2:latest
```

Access WebSSH2 at: `http://localhost:2222/ssh`

Images are published to GitHub Container Registry, Docker Hub and Quay.io; the examples below default to GHCR.

## Docker Images

### Official Images

- `ghcr.io/billchurch/webssh2:latest` - Multi-arch image promoted from the latest stable release
- `ghcr.io/billchurch/webssh2:main` - Rolling build produced from the tip of the `main` branch
- `ghcr.io/billchurch/webssh2:X.Y.Z`, `ghcr.io/billchurch/webssh2:X.Y`, `ghcr.io/billchurch/webssh2:X` - Semantic-version tags for release `webssh2-server-vX.Y.Z` (see [Releases](https://github.com/billchurch/webssh2/releases) for the current one). They are re-published when the `node:22-alpine` base image is patched, so they follow base patches ([ADR 0009](../adr/0009-base-image-pinned-release-tags-follow-patches.md))
- `ghcr.io/billchurch/webssh2:sha-<short>` - A build of one commit (for example `sha-14ab49f`). A rebuild of the same commit (such as a manual dispatch) moves the tag, so pin the image digest when you need an image that never changes

> All tags are also mirrored, with the same digests and signed by the same workflow, to Docker Hub as `billchurch/webssh2:<tag>` and to Quay.io as `quay.io/webssh2/webssh2:<tag>` (no anonymous pull rate limit; OpenShift users often prefer it).
>
> The Quay.io mirror is best-effort: it is skipped when it isn't configured and doesn't hold up a release when it fails, so a tag can be missing on Quay.io while it is on GHCR and Docker Hub. If one is missing, re-run the `mirror-quay` job of that release's `docker-publish` run, and pin by digest when you need an exact image.

Each release's notes list its pull commands for every registry. The `latest` lines appear only when that release moved `latest`, and Quay.io is added once its mirror has succeeded.

### Image Details

| Tag | Source | Notes |
|-----|--------|-------|
| `latest` | Newest stable release (`webssh2-server-vX.Y.Z`) | Promoted after automated release pipeline succeeds; a backport or prerelease doesn't move it |
| `main` | Current `main` branch | Best for testing upcoming changes; may change frequently |
| `X.Y.Z` / `X.Y` / `X` | Release `webssh2-server-vX.Y.Z` | Choose exactness: patch (`X.Y.Z`), minor (`X.Y`), or major (`X`) |
| `sha-<short>` | Specific commit (e.g. `sha-14ab49f`) | Rollback to a commit; a rebuild moves it, so pin the digest for reproducibility |

All tags reference the same multi-architecture manifest (`linux/amd64` and `linux/arm64`) and use the Node 22 Alpine runtime.

Images are signed with cosign and carry build provenance. To check an image before you deploy it, and pin the digest you checked, see [Verifying releases](../security/verifying-releases.md).

## Building Custom Image

### Basic Build

```bash
git clone https://github.com/billchurch/webssh2.git
cd webssh2
docker build -t my-webssh2 .
```

### How the image is built

The repo's [`Dockerfile`](../../Dockerfile) is already a multi-stage build:
it installs dependencies, builds the browser client and the server, and copies
only the compiled `dist/` and production dependencies into a `node:22-alpine`
runtime that runs as the non-root `node` user under `tini`. Start from it if
you need a custom image rather than writing one from scratch: a plain copy of
the sources with `npm ci --omit=dev` won't run, because the server and client
must be built first (`npm run build`).

## Configuration Methods

### 1. Environment Variables (Recommended)

```bash
docker run -d \
  --name webssh2 \
  -p 2222:2222 \
  -e WEBSSH2_LISTEN_PORT=2222 \
  -e WEBSSH2_SSH_HOST=ssh.example.com \
  -e WEBSSH2_SSH_PORT=22 \
  -e WEBSSH2_HEADER_TEXT="Docker WebSSH2" \
  -e WEBSSH2_HTTP_ORIGINS="*:*" \
  ghcr.io/billchurch/webssh2:latest
```

### 2. Using config.json

```bash
# Create config.json
cat > config.json << EOF
{
  "listen": { "port": 2222 },
  "ssh": { "host": "ssh.example.com" },
  "header": { "text": "Docker WebSSH2" }
}
EOF

# Mount config file
docker run -d \
  --name webssh2 \
  -p 2222:2222 \
  -v "$(pwd)/config.json:/srv/webssh2/config.json:ro" \
  ghcr.io/billchurch/webssh2:latest
```

### 3. Docker Compose

Create `docker-compose.yml`:

```yaml
version: '3.8'

services:
  webssh2:
    image: ghcr.io/billchurch/webssh2:latest
    container_name: webssh2
    restart: unless-stopped
    ports:
      - "2222:2222"
    environment:
      - WEBSSH2_LISTEN_PORT=2222
      - WEBSSH2_SSH_HOST=ssh.example.com
      - WEBSSH2_SSH_PORT=22
      - WEBSSH2_SSH_ALGORITHMS_PRESET=modern
      - WEBSSH2_HEADER_TEXT=Docker WebSSH2
      - WEBSSH2_HTTP_ORIGINS=https://yourdomain.com
      - DEBUG=webssh2:*
    # Optional: mount config file
    # volumes:
    #   - ./config.json:/srv/webssh2/config.json:ro
    networks:
      - webssh2-network

networks:
  webssh2-network:
    driver: bridge
```

Start:
```bash
docker-compose up -d
```

## Advanced Configurations

### With SSL/TLS

```bash
# Generate certificates
openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout key.pem -out cert.pem

# Run with SSL
docker run -d \
  --name webssh2-ssl \
  -p 2222:2222 \
  -v "$(pwd)/key.pem:/srv/webssh2/key.pem:ro" \
  -v "$(pwd)/cert.pem:/srv/webssh2/cert.pem:ro" \
  -e WEBSSH2_SSL_KEY=/srv/webssh2/key.pem \
  -e WEBSSH2_SSL_CERT=/srv/webssh2/cert.pem \
  ghcr.io/billchurch/webssh2:latest
```

### With SSH Private Key

```bash
# Prepare private key (single line format)
KEY=$(cat ~/.ssh/id_rsa | tr '\n' '~' | sed 's/~/\\n/g')

# Run with private key
docker run -d \
  --name webssh2-key \
  -p 2222:2222 \
  -e WEBSSH2_USER_NAME=myuser \
  -e WEBSSH2_USER_PRIVATE_KEY="$KEY" \
  ghcr.io/billchurch/webssh2:latest
```

### Behind Reverse Proxy (nginx)

```nginx
server {
    listen 443 ssl http2;
    server_name webssh.example.com;

    ssl_certificate /etc/nginx/ssl/cert.pem;
    ssl_certificate_key /etc/nginx/ssl/key.pem;

    location / {
        proxy_pass http://webssh2:2222;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Set `WEBSSH2_HTTP_TRUST_PROXY` to the proxy's address (for example
`-e WEBSSH2_HTTP_TRUST_PROXY=172.18.0.2`, or the proxy network's CIDR range) so
the gateway honors `X-Forwarded-Proto` and `X-Forwarded-For`. It then sends HSTS
and a `Secure` session cookie and logs the real client IP. See
[Running behind a reverse proxy](../configuration/CONFIG-JSON.md#running-behind-a-reverse-proxy-httptrustproxy).

## Kubernetes Deployment

### Basic Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: webssh2
spec:
  replicas: 2
  selector:
    matchLabels:
      app: webssh2
  template:
    metadata:
      labels:
        app: webssh2
    spec:
      containers:
      - name: webssh2
        image: billchurch/webssh2:latest
        ports:
        - containerPort: 2222
        env:
        - name: WEBSSH2_LISTEN_PORT
          value: "2222"
        - name: WEBSSH2_SSH_HOST
          value: "bastion.internal"
        resources:
          limits:
            memory: "512Mi"
            cpu: "500m"
          requests:
            memory: "256Mi"
            cpu: "250m"
---
apiVersion: v1
kind: Service
metadata:
  name: webssh2
spec:
  selector:
    app: webssh2
  ports:
  - port: 80
    targetPort: 2222
  type: LoadBalancer
```

### With ConfigMap

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: webssh2-config
data:
  WEBSSH2_LISTEN_PORT: "2222"
  WEBSSH2_SSH_HOST: "ssh.internal"
  WEBSSH2_HEADER_TEXT: "K8s WebSSH2"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: webssh2
spec:
  template:
    spec:
      containers:
      - name: webssh2
        image: billchurch/webssh2:latest
        envFrom:
        - configMapRef:
            name: webssh2-config
```

## Docker Security

### Run as Non-Root User

The published image already runs as the non-root `node` user (UID 1000). To
run it under another UID, pass `--user`, and mount a `/data` that user can
write to (a new named volume is owned by `node`, so use a host directory):

```bash
mkdir -p ./webssh2-data && sudo chown 1001:1001 ./webssh2-data
docker run -d --user 1001:1001 -p 2222:2222 \
  -v "$PWD/webssh2-data:/data" \
  ghcr.io/billchurch/webssh2:latest
```

### Security Scanning

```bash
# Scan image for vulnerabilities
docker scout cves billchurch/webssh2:latest

# Use Trivy
trivy image billchurch/webssh2
```

### Read-Only Container

```bash
docker run -d \
  --name webssh2-ro \
  --read-only \
  --tmpfs /tmp \
  -p 2222:2222 \
  billchurch/webssh2
```

## Resource Management

### Memory and CPU Limits

```bash
docker run -d \
  --name webssh2 \
  --memory="512m" \
  --memory-swap="512m" \
  --cpus="0.5" \
  -p 2222:2222 \
  billchurch/webssh2
```

### Health Checks

```dockerfile
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:2222/health', (r) => {process.exit(r.statusCode === 200 ? 0 : 1)})"
```

## Debugging

### Interactive Debug Session

```bash
docker run -it --rm \
  -p 2222:2222 \
  -e DEBUG="webssh2:*" \
  -e NODE_ENV=development \
  billchurch/webssh2
```

### Access Container Logs

```bash
# View logs
docker logs webssh2

# Follow logs
docker logs -f webssh2

# Last 100 lines
docker logs --tail 100 webssh2
```

### Execute Commands in Container

```bash
# Shell access
docker exec -it webssh2 sh

# Check configuration
docker exec webssh2 node -e "console.log(JSON.stringify(require('./app/config'), null, 2))"
```

## Docker Networks

### Custom Network

```bash
# Create network
docker network create webssh2-net

# Run container on network
docker run -d \
  --name webssh2 \
  --network webssh2-net \
  -p 2222:2222 \
  billchurch/webssh2
```

### Connect to Host Network

```bash
docker run -d \
  --name webssh2 \
  --network host \
  -e WEBSSH2_LISTEN_PORT=2222 \
  billchurch/webssh2
```

## Persistence

### Session Persistence

```bash
# Create volume for sessions
docker volume create webssh2-sessions

# Mount volume
docker run -d \
  --name webssh2 \
  -v webssh2-sessions:/srv/webssh2/sessions \
  -p 2222:2222 \
  billchurch/webssh2
```

## Common Issues

### DNS Resolution for SSH Hostnames

Docker containers use an internal DNS resolver (127.0.0.11) by default, which may not resolve external hostnames properly. If you see errors like `getaddrinfo ENOTFOUND hostname` when trying to connect to SSH servers by hostname, you need to configure DNS resolution.

**Symptoms:**
- Error: `DNS resolution failed for 'myhost'`
- Connecting by IP address works, but hostnames fail
- `getaddrinfo ENOTFOUND` errors in logs

**Solutions (in order of preference):**

#### 1. Configure DNS Servers (Recommended)

Add DNS servers to your Docker run command or Compose file:

```bash
# Docker run
docker run -d \
  --name webssh2 \
  --dns 8.8.8.8 \
  --dns 8.8.4.4 \
  -p 2222:2222 \
  ghcr.io/billchurch/webssh2:latest
```

```yaml
# Docker Compose
services:
  webssh2:
    image: ghcr.io/billchurch/webssh2:latest
    network_mode: "bridge"  # Required for custom DNS in Docker Compose
    dns:
      - 8.8.8.8
      - 8.8.4.4
    ports:
      - "2222:2222"
```

**Note:** The `network_mode: "bridge"` setting is required for custom DNS to take effect in Docker Compose. Without it, the `dns` configuration may be ignored.

#### 2. Mount Host's resolv.conf

Inherit DNS settings from the host system:

```bash
# Docker run
docker run -d \
  --name webssh2 \
  -v /etc/resolv.conf:/etc/resolv.conf:ro \
  -p 2222:2222 \
  ghcr.io/billchurch/webssh2:latest
```

```yaml
# Docker Compose
services:
  webssh2:
    image: ghcr.io/billchurch/webssh2:latest
    volumes:
      - /etc/resolv.conf:/etc/resolv.conf:ro
    ports:
      - "2222:2222"
```

#### 3. Use Host Network Mode (Not Recommended)

This bypasses Docker's network isolation entirely (security implications):

```bash
docker run -d \
  --name webssh2 \
  --network host \
  -e WEBSSH2_LISTEN_PORT=2222 \
  ghcr.io/billchurch/webssh2:latest
```

**Note:** IP addresses will work without any DNS configuration. Only hostnames require DNS setup.

### Cannot Connect to SSH Hosts

```bash
# Use host network mode
docker run -d --network host billchurch/webssh2

# Or specify DNS
docker run -d --dns 8.8.8.8 billchurch/webssh2
```

### WebSocket Connection Issues

Ensure your reverse proxy supports WebSocket:
- nginx: `proxy_set_header Upgrade $http_upgrade;`
- Apache: `ProxyPass / ws://localhost:2222/`

### Permission Denied

```bash
# Fix permissions
docker exec webssh2 chown -R node:node /srv/webssh2
```

## Best Practices

1. **Always use specific tags** in production (not `latest`)
2. **Set resource limits** to prevent resource exhaustion
3. **Use secrets management** for sensitive data
4. **Enable health checks** for container orchestration
5. **Use read-only containers** where possible
6. **Scan images regularly** for vulnerabilities
7. **Use multi-stage builds** to minimize image size

## Related Documentation

- [Installation Guide](./INSTALLATION.md)
- [Configuration Overview](../configuration/OVERVIEW.md)
- [Environment Variables](../configuration/ENVIRONMENT-VARIABLES.md)
- [Troubleshooting](../reference/TROUBLESHOOTING.md)
