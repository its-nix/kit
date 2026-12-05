---
name: orchestration
description: Use when deciding whether to split, delegate, parallelize, compare or independently verify work across agents or models, and how to do it with the least coordination.
---

# Orchestration

Choose how much coordination a task deserves. The goal is a verified business outcome per unit of time and cost, not agent activity. Every extra agent adds a brief, a handoff, a context the coordinator cannot see, and a result that must be checked. Spend that only where it buys accuracy, speed or risk reduction you can name.

This skill selects patterns. The methods stay in the skills that already own them; read the named skill before you follow it. If a named skill or plugin is not installed in the current harness, say so and follow the pattern description in [references/patterns.md](references/patterns.md) instead:

| Need | Owning skill |
| --- | --- |
| Plan, then execute a plan task by task with a reviewer per task | Superpowers `writing-plans`, `subagent-driven-development`, `executing-plans` |
| Independent problems in parallel | Superpowers `dispatching-parallel-agents` |
| Isolated working copies | Superpowers `using-git-worktrees` |
| Independent code review and acting on it | Superpowers `requesting-code-review`, `receiving-code-review`; NixKit `pre-push-review` binds a cross-model review to the pushed commits |
| Evidence before claiming success | Superpowers `verification-before-completion`; `iterate-until-verified` for repeated check-and-repair |
| Design review by reviewers without the drafting context | Google's Elephant-Goldfish Model plugin, when installed |

## Decide

Work through these in order. Stop at the first answer that fits.

1. **Do it directly** when one agent can finish it in one sitting, the acceptance check is cheap to run, and a mistake is cheap to undo. This is the default. Most tasks end here.
2. **Add a fresh-context verifier** (builder–verifier) when the change is consequential: it alters behavior others depend on, persisted state, money, security, deployment or an external contract. Where a host enforces this, as NixKit `pre-push-review` does at push wherever its hook is installed, it is not optional.
3. **Run in parallel** only the parts that share no files, state or ordering and each have their own acceptance check.
4. **Generate N candidates** only when quality varies a lot between attempts and an automated evaluation can rank them.
5. **Ask a council** only for a high-impact decision that is expensive to reverse and where informed models could reasonably disagree.
6. **Add a specialist reviewer** only for a named domain risk that the general verifier is unlikely to catch.

Compose patterns only when each one answers a different named risk (see [composition](references/patterns.md#composition)). If you cannot name the risk a pattern removes, do not use it.

## Always

- **Forward the original instruction verbatim.** Every delegated brief quotes the user's or owner's original words unchanged, then adds your context, constraints and acceptance checks below them. Never paraphrase the request in place of the quote. See [verbatim forwarding](references/patterns.md#verbatim-forwarding).
- **Fix the acceptance checks before work starts.** Each delegate gets objective checks it can run: a command, a test, a measurable observation or a rendered artifact to inspect. Keep them fixed while repairing failures.
- **Keep ownership.** Delegating a part never delegates the outcome. The owner integrates the results, runs the acceptance checks on the combined result and reports. A delegate's "done" is a claim, not evidence.
- **Brief like a peer.** State the goal, what is already ruled out, where to look and the exact output you need. A brief you cannot write clearly means you do not understand the task well enough to delegate it.
- **Record the pattern.** Where the host records orchestration (for example a launch record or a PR line), name the patterns you used in the [record grammar](references/patterns.md#record-names), so their cost and results can be compared later.

## Keep coordination cheap

- Prefer one well-briefed delegate over several thin ones.
- Do not delegate a lookup or a check you could run in a few steps yourself.
- Once you delegate something, do not also do it yourself. Wait for the result.
- Give delegates paths and pointers, not pasted file dumps. Ask for conclusions plus evidence, not transcripts.
- Bound every fan-out: a fixed N, a time or token budget, and a stop rule.
- A verifier that receives your conclusion tends to confirm it. Give it the original requirement and the artifact, not your self-assessment.
- No standing coordinators. A coordinator exists for one mission and ends with it.

## Choose models deliberately

- The verifier uses a different model from the builder: a different family when available, otherwise a different model. A model reviewing its own output shares its blind spots.
- Use the strongest available model where a mistake is expensive (council members, final verification of consequential work). Use faster, cheaper models for broad search, candidate generation and mechanical edits.
- When a model or provider is unavailable, say so. Do not silently substitute the builder's model as its own verifier.

Pattern details, failure modes and composition recipes: [references/patterns.md](references/patterns.md).
