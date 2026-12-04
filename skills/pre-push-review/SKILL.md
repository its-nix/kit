---
name: pre-push-review
description: Enforce and reuse a local independent Superpowers review for outgoing Git changes in managed clones.
---

Use upstream requesting-code-review, receiving-code-review and verification-before-completion. Supply the real requirements and every implementation session. Keep this skill installed outside the checkout being reviewed.

1. Install the Git hook once per clone with `node <skill>/gate.mjs install`. Linked worktrees share the hook. If another hook manager owns pre-push, call `node <skill>/gate.mjs pre-push "$@"` from that manager with the complete original stdin, and propagate failure. Existing hooks must receive the same input.
2. Register the intended destination and implementation evidence with `node <skill>/gate.mjs register origin feature main /path/to/requirements.md <session-id> [more-session-ids...]`. Specify the intended PR base and destination branch. Native Codex completed file edits supply the evidence. Changes with missing evidence block.
3. For an early review run `node <skill>/gate.mjs review origin feature`. An ordinary push performs the same review when required. Fetch the current base if its Git object is missing locally. Open the PR against the registered base and rerun review after retargeting.
4. Address feedback through upstream receiving-code-review, verify and push again. Use the existing PR owner for CI and automatic merge. Keep receipts local to the development host.

A successful receipt applies only to its repository, remote, branch, base, head, implementation models, requirements and installed reviewer template. Unsupported history and opaque changes require verifiable implementation evidence. This local gate assumes a cooperating development machine.
