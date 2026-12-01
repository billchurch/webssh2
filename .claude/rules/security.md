---
globs: app/ssh/**/*.ts, app/socket/**/*.ts, app/routes/**/*.ts, app/validation/**/*.ts
---

# Security Requirements

See `~/.claude/rules/supply-chain-security.md` for global security policy (forbidden patterns, ESLint rules, etc.)

## Input Validation
- Validate ALL external inputs at system boundaries
- Sanitize WebSocket messages in adapter layer
- Never trust client-provided data

## Authentication
- Never log credentials or sensitive data
- Use constant-time comparison for secrets
- Validate session tokens on every request

## Object Injection Prevention
```typescript
// WRONG - vulnerable to prototype pollution
const value = obj[userInput]

// CORRECT - use Map or explicit checks
const allowedKeys = new Set(['name', 'value'])
if (allowedKeys.has(userInput)) {
  const value = obj[userInput as keyof typeof obj]
}
```

## Error Handling
- Never expose stack traces to clients
- Log errors server-side with context
- Return generic error messages to users

## SSH-Specific
- Validate all SSH connection parameters
- Sanitize terminal input/output
- Properly handle SSH stream lifecycle
- Never expose SSH keys or passphrases
