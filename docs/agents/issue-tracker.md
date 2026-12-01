# Issue tracker: GitHub

Use `gh` for issues and pull requests in `billchurch/webssh2` on GitHub.
`origin` is the GitHub remote.

## Common operations

- Read: `gh issue view <n> --comments`.
- List: `gh issue list --label ready-for-agent`.
- Create: `gh issue create --title "..." --body-file <file>`.
- Comment: `gh issue comment <n> --body-file <file>`.
- Label: `gh issue edit <n> --add-label "..."` or `--remove-label "..."`.
- Close: `gh issue close <n>`.
- Read a PR: `gh pr view <n>` and `gh pr diff <n>`.
- List PRs: `gh pr list`.
- Comment on a PR: `gh pr comment <n> --body-file <file>`.

Write multiline bodies to a file (quoted heredoc) and pass `--body-file`.
Check `gh <command> --help` for flags before writes.

## Relationships and triage

Issues and PRs share one number space on GitHub. The five triage labels are
listed in [triage-labels.md](triage-labels.md).

When a skill says to fetch a ticket, read its issue and comments. When it says
to publish a finding, create a GitHub issue. For a wayfinding map, keep one
issue with a task list of children and `Part of #<map>` in each child.

Record blockers as `Blocked by: #<n>` in the issue body (and GitHub's native
sub-issue or dependency links where available). Start a child only once every
blocker is closed and its work has landed. `shikiri webssh2 start <n>` claims
it (`gh issue edit <n> --add-assignee @me`); an assigned issue counts as in
progress.

PR titles are conventional commits; descriptions include `Closes #<n>` and
evidence. Pending reviews keep the PR draft. Squash merge only.
