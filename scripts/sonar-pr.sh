#!/usr/bin/env bash
# What SonarCloud says about a pull request: its quality gate, and each open issue and security
# hotspot with file, line and rule. Reads SonarCloud's public API for this public project; no
# token. Run it on a draft PR once the SonarCloud check has finished (AGENTS.md, Checks).
#
#   scripts/sonar-pr.sh <PR number> [<head sha>]
#
# The head sha defaults to this checkout's HEAD; an analysis of any other commit doesn't count.
# Exit 0: gate OK, no open issues or hotspots. 1: findings or a failed gate. 2: no analysis of
# that commit yet (wait for the check and run it again), or a usage or network error.
set -euo pipefail

project=billchurch_webssh2
api=https://sonarcloud.io/api
pr=${1:-}
[[ "$pr" =~ ^[0-9]+$ ]] || { echo "usage: scripts/sonar-pr.sh <PR number> [<head sha>]" >&2; exit 2; }
sha=${2:-$(git rev-parse HEAD)}

get() {
  local path=$1
  curl -fsS --max-time 30 "$api/$path" || { echo "sonar-pr: SonarCloud didn't answer ($path)" >&2; exit 2; }
}

analysed=$(get "project_pull_requests/list?project=$project" |
  jq -r --arg pr "$pr" '.pullRequests[] | select(.key == $pr) | .commit.sha // empty')
if [[ -z "$analysed" ]]; then
  echo "sonar-pr: SonarCloud has no analysis of PR $pr yet; wait for its check and run this again" >&2
  exit 2
fi
if [[ "$analysed" != "$sha" ]]; then
  echo "sonar-pr: SonarCloud analysed ${analysed:0:12}, not $sha; wait for its check on the new push" >&2
  exit 2
fi

gate=$(get "qualitygates/project_status?projectKey=$project&pullRequest=$pr")
status=$(jq -r '.projectStatus.status' <<<"$gate")
echo "quality gate: $status (PR $pr at ${sha:0:12})"
jq -r '.projectStatus.conditions[] | select(.status != "OK")
  | "  failing: \(.metricKey) is \(.actualValue // "?"), limit \(.errorThreshold)"' <<<"$gate"

issues=$(get "issues/search?componentKeys=$project&pullRequest=$pr&resolved=false&ps=500")
n_issues=$(jq -r '.total' <<<"$issues")
echo "open issues: $n_issues"
jq -r '.issues[] | "  \(.severity) \(.type) \(.component | sub("^[^:]*:"; "")):\(.line // "-") \(.rule): \(.message)"' <<<"$issues"

hotspots=$(get "hotspots/search?projectKey=$project&pullRequest=$pr&ps=500")
n_hot=$(jq -r '.paging.total' <<<"$hotspots")
echo "security hotspots: $n_hot"
jq -r '.hotspots[] | "  \(.vulnerabilityProbability) \(.component | sub("^[^:]*:"; "")):\(.line // "-") \(.ruleKey): \(.message) (\(.status))"' <<<"$hotspots"

[[ "$status" == OK && "$n_issues" == 0 && "$n_hot" == 0 ]] || exit 1
echo "clean"
