---
name: self-review
description: Use before opening a PR to check your own diff against the shared blocking engineering rules.
---

Check your own change against the blocking rules in NixKit's `rules/` before a reviewer does. The Nix reviewer enforces the same text, so every violation you fix here saves a review round.

## Process

1. Find the rules. Read `rules/manifest.json` in the NixKit checkout (for example `~/kit/rules/`, or the repository you installed NixKit from). Read each listed file.
2. Get everything the PR would contain, committed or not: `git diff $(git merge-base <base> HEAD)`, where `<base>` is the branch the PR will target. This compares the merge base with your working tree, so it includes commits plus staged and unstaged edits to tracked files. Add new untracked files from `git ls-files --others --exclude-standard`.
3. For each blocking rule (`R-n`), look for its violation in the diff. Judge only from the diff and the code it shows, the same view the reviewer has.
4. Report one line per violation: `R-<n> <file>:<line> <what is wrong>`. If there are none, say `no blocking violations`.
5. Fix the violations you reported, unless the user told you to only report. Re-run the check, including step 2's command, so uncommitted fixes are checked too.

## Boundaries

- Blocking rules only. Mention an advisory rule (`A-n`) only if the user asks for it.
- Report what the diff shows. Do not guess about code you cannot see.
- Do not weaken a rule or skip one to get a clean result. If a rule seems wrong for this change, say so and let the user decide.
- This skill reads rules and your diff. It does not push, open a PR, or change anything outside the fix in step 5.
