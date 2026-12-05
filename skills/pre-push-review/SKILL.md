---
name: pre-push-review
description: Enforce and reuse a local independent Superpowers review for outgoing Git changes in managed clones.
---

Use upstream requesting-code-review, receiving-code-review and verification-before-completion. Supply the real requirements and every implementation session. Keep this skill installed outside every worktree of the repository being reviewed. When working on NixKit itself, install from a separate pinned checkout.

1. Install the Git hook once per clone with `node <skill>/gate.mjs install`. Linked worktrees share the hook. If another hook manager owns pre-push, call `node <skill>/gate.mjs pre-push "$@"` from that manager with the complete original stdin, and propagate failure. The installer chains an existing executable clone-local hook and preserves its input and failure behavior. Run `node <skill>/gate.mjs uninstall` from that same installation to restore it.
2. On a clean new branch, use `gate.mjs begin` with the registration arguments below before editing. This bounds reused sessions to new work. Use `register` to add contributing sessions or enroll work that has already begun. Register the intended destination and implementation evidence with `node <skill>/gate.mjs register origin feature main /path/to/requirements.md <session-id> [more-session-ids...]`. Specify the intended PR base and destination branch. Supply Codex session UUIDs or Claude session UUIDs prefixed with `claude:`. Native completed patch, Write and Edit records supply the evidence. Changes with missing evidence block.
3. For an early review run `node <skill>/gate.mjs review origin feature`. An ordinary push performs the same review when required. Fetch the current base if its Git object is missing locally. Open the PR against the registered base and rerun review after retargeting.
4. Address feedback through upstream receiving-code-review, verify and push again. Use the existing PR owner for CI and automatic merge. Keep receipts local to the development host.

A successful receipt applies only to its repository, remote, branch, base, head, implementation models, requirements and installed reviewer template. Unsupported history and opaque changes require verifiable implementation evidence. This local gate assumes a cooperating development machine.

For supported network pushes use the canonical GitHub HTTPS or SSH repository URL. Review a linear commit sequence against its intended integration branch. Local receipts and native transcripts share the developer account's trust boundary. A user with filesystem access can replace them or skip the hook. A rejected range stays blocked. A changed commit starts a fresh review. If a process is killed while reviewing, first confirm that it has exited before removing its abandoned `.pending` directory from the local decision store.

Use ordinary managed worktrees. Register from the implementation worktree before pushing from a linked one. Shell-generated edits, imports and history rewrites that native records cannot reconstruct block the push. Keep unrelated scratch work outside the files being reviewed.

Claude Code reviews with restricted file tools and native model fallback. It excludes every contributing Claude model family before dispatch and checks the returned assistant model. When Claude is missing, signed out, out of quota, or has no eligible model family, the gate can use DeepSeek V4 Pro through a signed-in OpenCode 2.x installation with OpenCode Go. The gate runs OpenCode in a temporary directory with fresh configuration and read-only snapshot access, checks the native transcript for the exact prompt, eligible assistant identity and allowed tools, and deletes the archived session. A substantive rejection or malformed Claude response still blocks the range.

The first rollout supports first-party Codex sessions and top-level Claude Code implementation sessions. Claude subagent edits and cross-repository pull requests are outside this rollout. Use a same-repository branch and register each supported implementation session. Malformed review output blocks the push and can be retried.
