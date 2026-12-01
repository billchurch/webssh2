# Domain docs

How the engineering skills read this repo's domain documentation when they
explore the code. webssh2 is a single-context repo.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/adr/`**: the ADRs that touch the area you're about to work in.

If one of these doesn't exist yet, carry on and don't mention it. Don't
suggest creating it up front. The `/domain-modeling` skill (reached through
`/grill-with-docs` and `/improve-codebase-architecture`) creates them when a
term or a decision is actually settled.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor
proposal, a hypothesis or a test name), use the term as `GLOSSARY.md`
defines it. Don't drift to a synonym the glossary avoids.

If the concept you need isn't in the glossary yet, either you're inventing
language the project doesn't use (reconsider) or there's a real gap (note it
for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an ADR, say so plainly rather than overriding it
silently:

> *Contradicts ADR 0001 (its title), but worth reopening because…*
