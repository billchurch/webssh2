# ADR 0004: The server sets theme policy, the client owns the colours, and one validator checks every theme

- **Status:** Accepted
- **Date:** 2026-05-02
- **Issue/PR:** [#513](https://github.com/billchurch/webssh2/pull/513), [#520](https://github.com/billchurch/webssh2/pull/520)

The built-in themes are compiled into the client, and themes are never
fetched at runtime. The server sends only theming policy, the allowed theme
names, and admin themes that have already been validated. Admin themes come
from `config.json` or a base64 env var.

Colours are hex only: `#rgba` and CSS named colours are rejected, although
xterm accepts them. One validator checks every input path: built-in, env,
config, paste and localStorage.

**Considered options:**

- Theme URLs or a theme directory loaded at runtime.
- Reusing the generic `json` env type, which swallows parse errors.
- Showing the picker to every user on upgrade (contradicts
  [ADR 0002](0002-new-features-are-opt-in.md)).
