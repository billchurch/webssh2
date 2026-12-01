---
allowed-tools: Bash
description: Manage Docker SSH test server for integration tests
---

# Docker SSH Test Server Management

Manage the Docker SSH test server used for integration and E2E testing.

## Start Server
```bash
docker run --rm -d --name webssh2-test-ssh -p 2289:22 \
  -e SSH_USER=testuser \
  -e SSH_PASSWORD=testpassword \
  ghcr.io/billchurch/ssh_test:alpine
```

## Stop Server
```bash
docker stop webssh2-test-ssh
```

## Check Status
```bash
docker ps --filter "name=webssh2-test-ssh"
```

## View Logs
```bash
docker logs webssh2-test-ssh
```

## Usage

The test SSH server runs on port 2289 with credentials defined in `tests/test-constants.ts`.

After starting the server, you can run:
- Integration tests: `npm run test`
- E2E SSH tests: `ENABLE_E2E_SSH=1 npx playwright test e2e-sftp`
