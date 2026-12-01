# Focused webssh2 sessions

Run `bin/webssh2-setup` on a fresh account, then `bin/webssh2-session`. The
setup installs the mise pins and checks for `rex` and `gh`. It installs no
plugins.

The launcher sets `AGENT_LOOP_MERGE_POLICY=squash` for `--coordinator` only
and unsets it for every other session (shikiri decision 0008). It exports
`WEBSSH2_ROOT`, loads project and local settings, adds this harness's
settings and loads no MCP servers. GitHub work goes through `gh`. User
settings and Chrome are excluded; project instructions (`CLAUDE.md` →
`AGENTS.md`) still load. Local settings and `.claude/worktrees/` stay out of
Git.

Your global gitignore ignores `.claude/`, so these files are in Git only
because they were added with `git add -f`. Add new ones the same way.

The status line is the shared `~/.local/bin/claude-statusline` (model,
context and branch).

The default name is `webssh2`; `-n`, `--name` and `--name=...` override it.
`--coordinator` as the first argument names it `webssh2-coordinator` and
points at [the playbook](../../docs/agents/coordinator.md). Other arguments
pass through to Claude Code, for example `-c` or `--resume <id>`. Remote
control is on by default (phone access through the Claude app);
`WEBSSH2_REMOTE=0` turns it off.

The coordinator squash-merges webssh2's PRs; issue agents never merge. shikiri
merges those changing `.claude/`, `AGENTS.md`, `CLAUDE.md`, `bin/` or
`mise.toml`, and Bill release PRs. Never tag, publish or deploy.

After merge, `shikiri webssh2 finish <N>` runs
`bin/webssh2-worktree-done issue-<N>-<slug>`. It requires a clean, registered
worktree at `~/.shikiri/worktrees/webssh2/issue-<N>` (shikiri decision 0004)
and a main clone in a directory named `webssh2`, refuses any other branch
name, fetches origin and proves the branch landed by ancestry or a matching
squash patch. It never forces removal.

Run `bash scripts/webssh2-harness.test.sh` for isolated launcher and worktree
cleanup checks.

These files come from shikiri's template, and `shikiri webssh2 diff` compares
them with it. This space's own rules go beside the template's, never in place
of them. In a JSON file, add keys and list items, such as more `deny` rules or
`autoMode` lines. In a text file, put them between `<!-- BEGIN SPACE: why -->`
and `<!-- END SPACE -->` (markdown) or `# BEGIN SPACE: why` and `# END SPACE`
(shell). `diff` lists those as the space's own and compares the rest.
