# Handoff

Read `AGENTS.md` before work: it holds this repo's purpose, its ground rules
and its checks. Keep employer and customer material out of this repository
unless `AGENTS.md` says it belongs here.

## Implement an issue

1. Read the issue and comments with `gh issue view <n> --comments`.
2. Before implementation, check every issue prerequisite against fetched
   `origin/main`, code, linked issues and PRs, and record the evidence. If an
   external prerequisite fails or can't be confirmed, comment on the issue,
   report the blocker and open no PR. Gaps within the issue's scope are work,
   not prerequisites.
3. Work in the worktree your brief names
   (`~/.shikiri/worktrees/webssh2/issue-<n>`, branch `issue-<n>-<slug>` from
   `origin/main`). Keep commits SSH-signed. Merge `origin/main` into the
   branch when needed and push normally; never force push.
4. Run the repository's checks after `mise install`: `shellcheck` on `bin/*`
   and `scripts/*.sh`, `bash scripts/webssh2-harness.test.sh`, the checks
   `AGENTS.md` lists, and any check the issue adds. Put the results in the PR.
5. Review on two axes against the base: documented standards and the issue's
   requirements, recorded separately on the PR. Security-sensitive changes
   (what is exposed, secret handling) also get a red-team review with
   outcomes recorded.
6. Open a PR with a conventional title, `Closes #<n>`, prerequisite evidence
   and check results. Keep it draft while a review is pending.
7. With the checks passing at the head and no open critical or major
   finding, mark it ready and report `ready for merge <PR> head <sha>`. Don't
   merge it: your Coordinator merges webssh2's PRs, and shikiri those that
   change `.claude/`, `AGENTS.md`, `CLAUDE.md`, `bin/` or `mise.toml`.

Never tag, publish or deploy. No agent attribution in Git or GitHub writes.

## Your Coordinator

The webssh2 Coordinator directs your work (shikiri decision 0003). It may
answer your permission prompts, and it sends instructions as lines starting
`Coordinator:`. Follow them as you would Bill's, within your issue. What
stays Bill's (spending, credentials, merging, deploying, exposing anything
to the internet, loosening a safety rule) still needs Bill.

## Reports and links

Report to the coordinator with
`~/Developer/shikiri/bin/shikiri webssh2 report <n> "<text>"` (the brief gives
the exact command). Report one of:

- `ready for merge <PR link> head <sha>; <one-line result>`
- `ready for shikiri <PR link> head <sha>; <one-line result>` (shikiri's
  paths, above)
- `blocked: <exact blocker>`

Write issues and PRs to Bill as full Markdown links:
`[#<n>](https://github.com/billchurch/webssh2/issues/<n>)` and `/pull/<n>`.
GitHub text can use bare `#<n>`.
