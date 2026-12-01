---
allowed-tools: Bash
description: Run complete quality verification (lint, typecheck, test, build)
---

Run the comprehensive verification suite to ensure code quality:

```bash
npm run lint && npm run typecheck && npm run test && npm run build
```

This command verifies:
1. **Lint**: ESLint + SonarQube rules pass with 0 warnings
2. **Typecheck**: TypeScript compilation with strict mode
3. **Test**: All Vitest unit and integration tests pass
4. **Build**: Production build succeeds

Use this before:
- Creating pull requests
- Pushing to remote branches
- After significant refactoring

If any step fails, fix the issues before proceeding.
