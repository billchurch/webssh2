---
globs: app/**/*.ts, tests/**/*.ts
---

# TypeScript Standards

## Type Safety
- No `any` - use `unknown` with type narrowing
- No `@ts-ignore` or `@ts-nocheck`
- No floating promises - handle all async
- Use `import type` for type-only imports

## Nullish Handling
- Prefer `??` over `||` for nullish coalescing
- Explicit `=== null` / `=== undefined` checks
- No implicit truthiness on non-booleans
- Optional chaining only when property is truly optional

## Pattern Matching
- Exhaustive switches with `never` for unhandled cases
- Early returns and guard clauses
- Max nesting depth: 4 levels

## Code Style
- `const` default, `let` when needed, never `var`
- Template literals over concatenation
- `===`/`!==` for all comparisons
- Single quotes, no semicolons, 100 char lines
- Curly braces for all control structures
- `for...of` for iterables (not `for...in`)

## Module System
- ESM only with `.js` extensions in imports
- No `require()` or dynamic imports

## Complexity Limits
- Cyclomatic complexity: max 12
- Statements per function: max 20
- Lines per function: max 75
- Parameters: max 5
- Nesting depth: max 4

## Common Lint Fixes

### Nullable Checks
```typescript
// WRONG
if (!value) { }
if (obj) { }

// CORRECT
if (value === undefined || value === null) { }
if (value !== undefined && value !== null) { }
```

### Nullish Coalescing
```typescript
// WRONG
const timeout = config.timeout !== undefined ? config.timeout : 5000

// CORRECT
const timeout = config.timeout ?? 5000
```

### Negated Conditions (S7735)
```typescript
// WRONG
const result = value !== '' ? value : DEFAULT_VALUE

// CORRECT
const result = value === '' ? DEFAULT_VALUE : value
```

### Type Assertions
```typescript
// WRONG
const stream: any = getStream()

// CORRECT
const stream = getStream() as ClientChannel
const data: unknown = request
if (typeof data === 'object' && data !== null && 'command' in data) {
  const command = (data as { command: string }).command
}
```

### Async Without Await
```typescript
// WRONG
async function disconnect(): Promise<Result<void>> {
  return ok(undefined)
}

// CORRECT
function disconnect(): Promise<Result<void>> {
  return Promise.resolve(ok(undefined))
}
```

### Conditional Properties
```typescript
// WRONG
const config = {
  password: credentials.password ?? undefined
}

// CORRECT
const config: AuthConfig = { username, host }
if (credentials.password !== undefined && credentials.password !== '') {
  config.password = credentials.password
}
```

### ESLint Disable (rare!)
```typescript
// Only for false positives, always specify rule
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
if (connectionId !== undefined) { }
```

## SSH2 Types
```typescript
import type { ClientChannel, PseudoTtyOptions } from 'ssh2'
import type { Duplex } from 'node:stream'

interface SSH2Stream extends Duplex {
  setWindow?(rows: number, cols: number): void
}
```

## Result Types
```typescript
type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E }
```
