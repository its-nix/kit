# Specification engineering and verification loops

NixKit prioritizes two outcomes: a specification that another agent can implement without relying on the author's conversation, and evidence that the resulting behavior satisfies that specification. Supporting tools earn their place by improving one of those outcomes.

## Specification engineering

Use the reviewed Matt Pocock-derived skills for discovery and a single implementation-ready specification. `grill-with-docs` and `domain-modeling` clarify behavior, vocabulary, invariants, and architectural decisions; `to-spec` records the agreed result. `to-tickets` and `writing-plans` turn it into executable work when needed.

When the project benefits from separating product behavior from implementation, use the two spec writers from [Warp](https://github.com/warpdotdev/common-skills/tree/8792394ff1b655e0af451b8fabb68ef0cfcbd208/.agents/skills):

| Skill | Deliverable | Contribution |
| --- | --- | --- |
| `write-product-spec` | `specs/<id>/PRODUCT.md` | Numbered, observable behavior invariants, including states, transitions, failures, and consumer expectations. |
| `write-tech-spec` | `specs/<id>/TECH.md` | Code-grounded implementation decisions and validation mapped to the behavior invariants. |

Both writers allow a feature name without a tracker issue. Their upstream examples refer to Warp, and their optional agent tooling is host-specific. NixKit selects these individual writers, not Warp's broader `spec-driven-implementation` workflow, which requires a Linear issue. Their related-skill lists are recommendations, not a promise that the rest of the Warp suite is installed.

Choose one document format per effort. Preserve an existing repository's spec conventions. Small, explicit changes can proceed directly to implementation and verification.

Preview the three new selections with the existing CLI:

```bash
./install.sh --skills --agent codex \
  --skill write-product-spec --skill write-tech-spec \
  --skill iterate-until-verified
```

Add `--apply` to install them for the selected agent. This installs skill files; it does not start a workflow or install EGM.

## Independent design review with Elephant Goldfish

[Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model/tree/e9e1f06aa4e26e95cd4ed37210a0632202c429e9) is a Google-hosted, Apache-2.0 companion plugin. The Elephant drafts with project context. Goldfish reviewers receive the document and selected source material in fresh contexts, exposing assumptions the document left unstated.

The useful entry points are `egm-draft` for detailed design, `egm-review` for staged design review, `egm-review-loop` for configured document review, and `egm-drift-report` for comparing documents with source code. The review loop has convergence and churn rules, a five-round cap, and interactive resolution checkpoints. Drafting also has explicit author decision gates, so this is a deliberate choice for substantial designs rather than a default for every change.

Install the [whole upstream plugin using its supported harness route](https://github.com/google/elephant-goldfish-model/blob/e9e1f06aa4e26e95cd4ed37210a0632202c429e9/docs/harnesses.md). Individual directories depend on root-level `agents/`, `resources/`, and `docs/`; copying only skills loses required files. EGM is therefore absent from `sources.json` and is not bundled by NixKit. A companion installation follows upstream's update policy independently of NixKit's skill pins.

Goldfish review requires genuine context isolation. A reviewer without a fresh context cannot stand in for it. Source comparison and document review also do not prove runtime behavior.

## Verification loops

The core combination is Superpowers' `verification-before-completion` and [Meng To's `iterate-until-verified`](https://github.com/mengto/skills/tree/5ea1661a0e05d82b054553daaa6baf6d0233c33c/agent-skills/codex/iterate-until-verified). The first governs completion claims; the second makes acceptance gates drive repeated repairs. The loop supports sequential work when delegation is unavailable, but that fallback does not create an independent reviewer.

Use a small acceptance matrix with one row per important requirement:

| Requirement | Check | Pass condition | Evidence |
| --- | --- | --- | --- |
| Invalid input is rejected | Exercise the actual API or CLI | Documented error; no state change | Command, exit status, observed response |
| Existing data survives migration | Run the migration against a fixture | Required records and invariants preserved | Fixture version and result |
| A UI flow remains usable | Render and exercise the relevant states | Required actions, focus, and layouts work | Screenshots and interaction observations |

These rows illustrate the format; derive the actual gates from the current task and repository.

1. Agree on behavior and checks before implementation. Identify which checks require runtime, visual, or target-environment evidence.
2. Implement a meaningful increment, then run the relevant repository checks. Reuse a combined check command when it already covers the required gates.
3. Inspect failed results, reproduce the cause, and make a focused repair. Preserve the intended behavior and acceptance criteria. A change to the requirements is a design decision, not a way to turn a failing gate green.
4. Re-run the failed gate and regressions affected by the repair. Evidence must correspond to the final artifact or code revision.
5. Use an independent reviewer where the risk and available capabilities warrant one. Supply the requirements, evidence, and artifact without the implementer's self-assessment.
6. Finish when the required gates have evidence, or report the exact unresolved gate and dependency when progress cannot continue.

Set a task-specific repair budget before an extended loop. Meng To's upstream skill uses progress and blocking conditions rather than a numeric iteration cap; NixKit recommends a stated round or time budget so repeated checks have an explicit stopping point. Repeating an unchanged successful check adds little evidence. Re-run it after relevant changes, a new failure, or a specific unresolved concern.

Keep local verification separate from target acceptance. Record the environment, revision or installed version, check, and result when a task requires staging or production validation. Missing access, a failed tool, or a skipped reviewer remains an evidence gap. Review agreement is not a substitute for an executed test.

## Source selection

The additions use unchanged upstream payloads with existing installer support for repository subpaths:

| Source | Immutable revision | Selected packages | License |
| --- | --- | --- | --- |
| `warpdotdev/common-skills` | `8792394ff1b655e0af451b8fabb68ef0cfcbd208` | `.agents/skills/write-product-spec`, `.agents/skills/write-tech-spec` | [MIT](https://github.com/warpdotdev/common-skills/blob/8792394ff1b655e0af451b8fabb68ef0cfcbd208/LICENSE) |
| `mengto/skills` | `5ea1661a0e05d82b054553daaa6baf6d0233c33c` | `agent-skills/codex/iterate-until-verified`, including its references and agent metadata | [MIT](https://github.com/mengto/skills/blob/5ea1661a0e05d82b054553daaa6baf6d0233c33c/LICENSE) |

Other reviewed candidates remain outside the catalog:

| Candidate | Decision |
| --- | --- |
| [ECC verification-loop](https://github.com/affaan-m/ECC/blob/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b/skills/verification-loop/SKILL.md) | Its build/type/lint/test/diff checklist is useful, but its fixed coverage target, stack-specific commands, and grep commands that print possible secret values are unsuitable as NixKit's general verification default. |
| [ECC eval-harness](https://github.com/affaan-m/ECC/blob/d2ef2680594f9a17526a6e1a2e18b3d242c5d17b/skills/eval-harness/SKILL.md) | Agent reliability evaluation is a separate use case. Its local utilities also live outside the skill directory, so a skills-only copy is incomplete. |
| [Christoffer Berg's review-loop](https://github.com/christofferbergj/agent-skills/blob/d923d758356f0a7f9720d5a68d06a02f3ace1c97/skills/reviews/review-loop/SKILL.md) | Has a three-round limit and evidence requirements, but depends on a larger set of review, principles, and cross-vendor dispatch skills plus another authenticated model. Reconsider as a complete integration. |
| [maxgfr verify](https://github.com/maxgfr/skills/blob/c3b5877caa239ba038ccddbdd13163b78329ae03/skills/verify/SKILL.md) | Provides honest PASS/FAIL/UNPROVEN check reporting, but explicitly runs once and never repairs. It does not add the repair loop prioritized here. |

Catalog inclusion makes the three selected skills available to the CLI installer. The NixKit plugin bundles eight committed skills, with the six reviewed adaptations exposed under their plain names. A real fetch in a disposable checkout matched all five packaged files to their pinned Git blobs, verified native links, and verified offline Hermes copies and repeat installation. These checks establish packaging behavior; effectiveness on real feature work still requires a representative task with recorded requirements, results, repair rounds, and verification cost.
