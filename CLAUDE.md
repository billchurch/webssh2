# CLAUDE.md

Read [AGENTS.md](AGENTS.md): it holds this repo's purpose, layout and rules.

@AGENTS.md

Git: settings are repo-local in `.git/config`: SSH signing
(`gpg.format=ssh`, `commit.gpgsign=true`), the commit identity, and
HTTPS push and pull through `gh`. Use plain `git commit` with no flags (no
`-s`); commits are signed automatically. Never commit secrets, environment
files or credential files (see `.gitignore`).
