#!/usr/bin/env bash
# Opens or updates the daily pull request. Runs from update-skills.yml.
set -euo pipefail
if git diff --quiet -- sources.json; then
  if [ "$FLAGGED" = "true" ]; then
    # Nothing to open a pull request for, so fail the run to tell a human.
    cat "$REPORT"
    echo "::error::Upstream skill findings need a human, and no skill pin moved."
    exit 1
  fi
  echo "No skill pins moved."
  exit 0
fi
branch="bot/update-skills-$(date -u +%Y-%m-%d)"
bot="41898282+github-actions[bot]@users.noreply.github.com"
git config user.name "github-actions[bot]"
git config user.email "$bot"
# A rerun on the same day replaces that day's branch, but never a commit that someone else added.
old="$(git ls-remote origin "refs/heads/$branch" | cut -f1)"
if [ -n "$old" ]; then
  git fetch --quiet origin "$old"
  emails="$(git log --format='%ae%n%ce' "origin/main..$old")"
  if [ -n "$emails" ] && grep -qvxF "$bot" <<< "$emails"; then
    echo "::error::$branch has a commit that is not the bot's. Merge or close that pull request and delete its branch first."
    exit 1
  fi
fi
git switch -c "$branch"
git commit -m "Move skill pins forward" -- sources.json .claude-plugin/marketplace.json .agents/plugins/marketplace.json
git push --force-with-lease="refs/heads/$branch:$old" origin "HEAD:refs/heads/$branch"
pr="$(gh pr list --head "$branch" --state open --json number --jq '.[0].number')"
if [ -n "$pr" ]; then
  gh pr edit "$pr" --body-file "$REPORT"
else
  pr="$(gh pr create --base main --head "$branch" --title "Move skill pins forward" --body-file "$REPORT")"
fi
# GitHub runs nothing for a pull request that a workflow opens, so start the required checks here.
gh workflow run ci.yml --ref "$branch"
if [ "$FLAGGED" = "true" ]; then
  gh label create needs:review --force --color d93f0b --description "Needs a human review"
  gh pr edit "$pr" --add-label needs:review
fi
