#!/usr/bin/env bash
# Isolated checks: never starts an agent or touches real worktrees.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Physical path: git records worktrees that way (/var is /private/var on macOS).
scratch="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$scratch"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
mkdir -p "$scratch/tools" "$scratch/webssh2/.claude/harness" "$scratch/webssh2/bin"
cp "$root/bin/webssh2-session" "$scratch/webssh2/bin/"
cp "$root/.claude/harness/"* "$scratch/webssh2/.claude/harness/"
cat > "$scratch/tools/claude" <<'MOCK'
#!/usr/bin/env bash
printf 'policy=%s\n' "${AGENT_LOOP_MERGE_POLICY-unset}"
printf 'altscreen=%s\n' "${CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN-unset}"
printf '%s\n' "$@"
MOCK
chmod +x "$scratch/tools/claude"
launcher="$scratch/webssh2/bin/webssh2-session"
# A session's own WEBSSH2_REMOTE or merge policy must not leak into these runs.
run() { env -u WEBSSH2_REMOTE -u AGENT_LOOP_MERGE_POLICY -u CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN PATH="$scratch/tools:$PATH" "$@"; }
# The coordinator alone gets the merge policy (shikiri decision 0008); an issue agent never
# does, even from a shell that has it.
run "$launcher" --coordinator > "$scratch/args"
grep -qx 'policy=squash' "$scratch/args" || fail 'the coordinator has no merge policy'
run "$launcher" 'issue brief' > "$scratch/args"
grep -qx 'policy=unset' "$scratch/args" || fail 'an issue agent got a merge policy'
run env AGENT_LOOP_MERGE_POLICY=squash "$launcher" 'issue brief' > "$scratch/args"
grep -qx 'policy=unset' "$scratch/args" || fail 'the merge policy reached an issue agent'
# Arguments pass through, and a bare prompt comes last (after the harness options).
run "$launcher" -c --model opus 'issue brief' > "$scratch/args"
grep -qx -- '-c' "$scratch/args" || fail '-c did not pass through'
[[ "$(grep -A1 -x -- --model "$scratch/args" | tail -1)" == opus ]] || fail '--model did not pass through'
[[ "$(tail -1 "$scratch/args")" == 'issue brief' ]] || fail 'the prompt is not the last argument'
run "$launcher" --coordinator > "$scratch/args"
grep -qx 'webssh2-coordinator' "$scratch/args"
grep -qx "You're the webssh2 coordinator; read docs/agents/coordinator.md and follow it." "$scratch/args"
grep -qx 'project,local' "$scratch/args"
grep -qx -- '--strict-mcp-config' "$scratch/args"
grep -qx -- '--settings' "$scratch/args"
# The classic renderer, so Rex's right-click menu works on the pane; Bill's output style.
grep -qx 'altscreen=1' "$scratch/args" || fail 'the launcher allows the fullscreen renderer'
grep -q '"tui": "default"' "$root/.claude/harness/settings.json" || fail 'the harness does not set the classic renderer'
grep -q '"outputStyle": "Proactive"' "$root/.claude/harness/settings.json" || fail 'the harness does not set the Proactive output style'
grep -qx -- '--remote-control' "$scratch/args" || fail 'remote control is not on by default'
[[ "$(grep -A1 -x -- --remote-control "$scratch/args" | tail -1)" == webssh2 ]] || fail 'remote control is not named after the repo'
run env WEBSSH2_REMOTE=0 "$launcher" --coordinator > "$scratch/args"
! grep -qx -- '--remote-control' "$scratch/args" || fail 'WEBSSH2_REMOTE=0 did not drop remote control'
run "$launcher" -p 'test prompt' > "$scratch/args"
grep -qx webssh2 "$scratch/args"
run "$launcher" --name custom > "$scratch/args"
[[ "$(grep -A1 -x -- --name "$scratch/args" | tail -1)" == custom ]] || fail 'default name overrides caller'
# Throwaway remote, primary checkout and shikiri-style issue worktrees.
git init -q --bare "$scratch/remote.git"
repo="$scratch/webssh2"
wt="$scratch/worktrees/webssh2"
export SHIKIRI_WORKTREES="$scratch/worktrees"
mkdir -p "$wt"
git -C "$repo" init -q -b main
git -C "$repo" config user.name 'Harness Test'
git -C "$repo" config user.email 'test@example.invalid'
git -C "$repo" config commit.gpgsign false
git -C "$repo" config core.hooksPath /dev/null
# The isolated repository has no dependency install or account hooks.
printf 'base\n' > "$repo/example"
git -C "$repo" add example
git -C "$repo" commit -qm base
git -C "$repo" remote add origin "$scratch/remote.git"
git -C "$repo" push -q -u origin main
cleanup="$root/bin/webssh2-worktree-done"
(cd "$repo" && "$cleanup" main >/dev/null 2>&1) && fail 'main accepted'
# A main clone in a directory not named webssh2 is refused, whatever the branch.
git clone -q "$scratch/remote.git" "$scratch/other"
(cd "$scratch/other" && "$cleanup" issue-1-test >/dev/null 2>"$scratch/err") &&
  fail 'a clone not named webssh2 accepted'
grep -q 'expected a directory named webssh2' "$scratch/err" ||
  fail 'a misnamed clone was refused for another reason'
# A worktree beside the main clone (the Herdr layout) isn't one of shikiri's.
git -C "$repo" worktree add -qb issue-3-side "$scratch/webssh2-issue-3-side"
(cd "$repo" && "$cleanup" issue-3-side >/dev/null 2>&1) && fail 'a sibling worktree accepted'
[[ -d "$scratch/webssh2-issue-3-side" ]] || fail 'sibling worktree touched'
git -C "$repo" worktree add -qb issue-1-test "$wt/issue-1"
printf 'change\n' >> "$wt/issue-1/example"
git -C "$wt/issue-1" commit -qam change
if (cd "$repo" && "$cleanup" issue-1-test >/dev/null 2>&1); then fail 'unmerged branch removed'; fi
[[ -d "$wt/issue-1" ]] || fail 'unmerged worktree touched'
git -C "$repo" merge -q --squash issue-1-test
git -C "$repo" commit -qm squash
git -C "$repo" push -q origin main
printf 'dirty\n' > "$wt/issue-1/untracked"
if (cd "$repo" && "$cleanup" issue-1-test >/dev/null 2>&1); then fail 'dirty worktree removed'; fi
rm "$wt/issue-1/untracked"
(cd "$repo" && "$cleanup" issue-1-test)
[[ ! -d "$wt/issue-1" ]] || fail 'merged worktree remains'
if git -C "$repo" show-ref --verify --quiet refs/heads/issue-1-test; then fail 'merged branch remains'; fi
# Ancestry path also removes a fast-forwarded branch.
git -C "$repo" worktree add -qb issue-2-test "$wt/issue-2"
printf 'second\n' >> "$wt/issue-2/example"
git -C "$wt/issue-2" commit -qam second
git -C "$repo" merge -q --ff-only issue-2-test
git -C "$repo" push -q origin main
(cd "$repo" && "$cleanup" issue-2-test)
echo 'PASS: launcher, unmerged/dirty/sibling/misnamed refusal, squash and ancestry cleanup'
