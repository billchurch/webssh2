---
globs: tests/**/*.ts, **/*.test.ts, **/*.spec.ts
---

# Testing Conventions

## Critical Rule: Test Constants

NEVER hardcode credentials, IPs, or ports in test files.

```typescript
// WRONG - Never do this
const username = 'testuser'
const password = 'testpassword'
const host = 'localhost'
const port = 2289

// CORRECT - Always import from test-constants
import {
  TEST_USERNAME,
  TEST_PASSWORD,
  TEST_SSH,
  TEST_PORTS
} from '@tests/test-constants.js'

const credentials = {
  username: TEST_USERNAME,
  password: TEST_PASSWORD,
  host: TEST_SSH.HOST,
  port: TEST_SSH.PORT
}
```

## Test Framework
- **Default**: Vitest for all new unit/integration tests
- **E2E**: Playwright for browser automation
- **Legacy**: Some older tests use Node.js built-in test runner

## Test Organization
- Unit tests: `tests/unit/`
- Integration tests: `tests/integration/`
- E2E tests: `tests/playwright/`
- Shared constants: `tests/test-constants.ts`

## Test Patterns

### Builder Functions
```typescript
import { TEST_USERNAME } from '@tests/test-constants.js'

const aSession = (overrides?: Partial<Session>): Session => ({
  id: createSessionId('test-123'),
  username: TEST_USERNAME,
  status: 'active',
  createdAt: new Date('2024-01-01'),
  ...overrides
})
```

### Pure Function Testing
- Test pure logic without mocks when possible
- Use dependency injection to make code testable
- Prefer integration tests over excessive mocking

## Docker Test Server
```bash
docker run --rm -d -p 2289:22 \
  -e SSH_USER=testuser \
  -e SSH_PASSWORD=testpassword \
  ghcr.io/billchurch/ssh_test:alpine
```
