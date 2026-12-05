# Orchestration patterns

Each pattern lists when it pays, when it does not, the cheapest correct form, and its record name. `direct` (one agent, no delegation) is the baseline every other pattern must beat.

## Record names

Hosts that record orchestration use this one vocabulary: `direct`, `builder-verifier`, `parallel`, `best-of-n`, `council`, `specialist-review`. A record is one name or several joined by `+` in the order used, with no spaces, for example `Orchestration: parallel+builder-verifier`. `direct` is never combined with another name. Verbatim forwarding applies to every delegation and has no record name.

## Builder–verifier

Record name: `builder-verifier`.

- **Use when** the work is consequential: behavior others depend on, persisted data or formats, money, security, deployment, external contracts, or anything a later reader will trust without re-checking.
- **Avoid when** the change is trivial and its acceptance check fully decides correctness (a typo, a formatter run, a passing deterministic test of a one-line fix). The check is the verifier.
- **How.** The builder works and runs the acceptance checks. A verifier in a fresh context, on a different model, receives only the original requirement (verbatim), the acceptance checks and the artifact or diff. It does not receive the builder's reasoning or self-assessment. It returns a verdict with evidence. The builder fixes findings through Superpowers `receiving-code-review`; changed work gets a fresh verification. For code, NixKit `pre-push-review` performs and enforces this at push and prints an `Independent-review:` attestation line with `attest`.
- **Failure modes.** Verifier gets the builder's summary and rubber-stamps it. Same model reviews itself. Verifier given no acceptance checks invents its own scope. Fixes after approval go unreviewed.

## Parallel execution

Record name: `parallel`.

- **Use when** two or more tasks share no files, no mutable state and no ordering, and each has its own acceptance check. Typical: independent bug fixes in separate modules, research questions with separate sources, per-venture or per-file audits.
- **Avoid when** tasks touch the same files or shared state, one needs another's output, the whole job is small, or integration would cost more than the time saved.
- **How.** Follow Superpowers `dispatching-parallel-agents`. Give each code task its own branch and Git worktree (Superpowers `using-git-worktrees`, or the host's worktree workspace) so implementations cannot overwrite each other. Brief every delegate with the same verbatim instruction plus its own slice. The owner integrates and re-runs the acceptance checks on the combined result.
- **Failure modes.** Hidden coupling surfaces as merge conflicts or contradictory changes. Fan-out wider than the owner can check. Delegates duplicate the same discovery work.

## Best of N

Record name: `best-of-n`.

- **Use when** output quality varies a lot between attempts and an automated evaluation can score or rank candidates: tests passing, a benchmark, a measurable metric, a lint count, a rendered comparison. Typical: a tricky algorithm, a performance fix, copy variants scored against a rubric checked by a different model.
- **Avoid when** there is no automated evaluation (you would just pick by taste at N times the cost), the first attempt usually succeeds, or candidates cannot run in isolation.
- **How.** Fix the evaluation first. Generate a small N (2–3 is usually enough) with independent contexts, varied models or approaches, each in its own worktree for code. Run the same evaluation on every candidate, select by score, and discard the rest. Record N and the winning margin; a small margin means N was not worth it.
- **Failure modes.** Evaluation changed after seeing candidates. Picking by length or confidence instead of the score. Merging parts of several candidates without re-evaluating the merge.

## Multi-model council

Record name: `council`.

- **Use when** a decision is high impact, expensive to reverse and genuinely uncertain: architecture or data-model choices, a pricing proposal, a security posture, a venture pivot, a migration plan.
- **Avoid when** the decision is reversible (decide and move), a check or a small experiment can settle it, or it is a matter of fact you can look up.
- **How.** Write one decision brief: the original question verbatim, options, constraints, evidence and the criteria. Send the same brief to two or three members on different model families, each in a fresh context, without other members' answers. Ask each for a recommendation, its reasoning, the strongest argument against it, and what evidence would change its mind. The owner decides, records the disagreements and the reason for the decision. The council advises. It never approves founder-gated actions.
- **Failure modes.** Members see each other's answers and converge. A majority vote replaces reasoning. A council is used to avoid making a reversible decision.

## Specialist reviewers

Record name: `specialist-review`.

- **Use when** a change carries a named domain risk that a general verifier is unlikely to catch: authentication, secrets and permissions; payments and money movement; data migrations and retention; privacy or regulated data; accessibility; concurrency and ordering; performance budgets; legal or brand claims in public copy.
- **Avoid when** you cannot name the specific risk, or the general verifier plus existing checks already cover it.
- **How.** Run the specialist in addition to the general verifier, with a narrow brief: the original requirement verbatim, the risk to examine, the relevant artifact and the checks that already ran. Use an installed domain skill (for example web accessibility, performance or browser security) as its method. One specialist per named risk, run in parallel with the general verifier.
- **Failure modes.** Specialists with vague briefs produce generic findings. Too many specialists for a small change.

## Verbatim forwarding

Record name: none; it applies to every delegation.

- **Always** quote the original instruction unchanged at the top of every brief, in a clearly delimited block. Add your context, decomposition, constraints and acceptance checks after it. When a delegate delegates further, it forwards the same original block, not its own summary.
- **Why.** Each paraphrase loses constraints and adds the paraphraser's assumptions. The delegate and any verifier must be able to check the work against what was actually asked.
- **How.** Keep the original instruction in a file outside the working tree and pass it unchanged. Use the same file as the requirements for independent review, so the verifier judges against the original words. If the original is long, still forward it whole and point to the part this delegate owns.
- **Failure modes.** Summarizing "for brevity". Dropping the non-goals or constraints. A verifier judging against the builder's restated plan.

## Composition

Compose patterns for complex missions only when each pattern removes a different named risk. Examples:

- **Large feature.** Plan with Superpowers `writing-plans`, then `subagent-driven-development`. Independent plan tasks run in `parallel` worktrees. The whole change gets one `builder-verifier` pass by a different model before push. Record `parallel+builder-verifier`.
- **Risky migration.** `council` on the migration design, then direct implementation, then `builder-verifier` plus a `specialist-review` for data safety. Record `council+builder-verifier+specialist-review`.
- **Performance fix.** `best-of-n` with a benchmark as the evaluation, then `builder-verifier` on the winner. Record `best-of-n+builder-verifier`.

Composition rules:

1. One owner holds the original instruction and the acceptance checks across the whole mission.
2. Each stage's output is evidence for the next stage, not a claim.
3. Verify the integrated result, not just the parts.
4. Stop adding stages when the next one does not remove a named risk.

## Measuring whether a pattern paid off

Compare against `direct` on the same kind of work: time to an accepted outcome, tokens or cost, verification failures, rework (repeat attempts, fixes after review, reverts) and the business outcome. A pattern whose verification failures or rework stay high, or whose cost rises without fewer defects or faster outcomes, should be used less. Record "inconclusive" when the evidence is thin.
