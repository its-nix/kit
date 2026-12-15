# Cross-harness NixKit design

> [!WARNING]
> Built on branch `feat/cross-harness-skills`, awaiting merge. Items marked **open** need research or a decision before implementation.

NixKit gives every harness the same curated set of skills, which stays current with upstream. Superpowers is the main stack and is linked as a whole plugin. A few skills come from Matt Pocock, pstack and gstack, through a pinned list. A daily job opens a PR to move the pins. One file in NixKit, `sources.json`, drives both paths and every harness's config.

## Goals and non-goals

Goals:

- The same skills and the same behaviour on Claude Code, Codex, OpenCode, Hermes, AGY and Grok.
- Upstream updates arrive without manual work.
- Only hand-picked skills are active. A skill that upstream adds never switches on by itself.
- Each step of the work has exactly one owning skill.
- The leanest setup that works everywhere.

Non-goals:

- Provisioning MCP servers. The existing rule stays.
- Orchestration and work-state tracking. Those belong to Nix OS: see [Nix OS dependency](#nix-os-dependency).
- Paperclip. It is not part of the system.

## Harness roles

| Harness | Role | Scoped skills |
| --- | --- | --- |
| Claude Code (in T3 Code) | Daily work; calls the other harnesses on demand | Full core |
| Codex | Second-model reviewer | Review core |
| OpenCode | Cheap Chinese models for bulk work | Core, minus review |
| AGY | YouTube and Nano Banana images | YouTube fetch, image generation |
| Grok | X (Twitter) research | X search |
| Hermes | Being retired by the Nix OS refactor; supported until then | Core |

Orchestration moves to the T3 Code master agent (`nix-master` skill) in the Nix OS refactor. Hermes is removed in that plan's Phase 9.

## Stack choice

Five stacks were reviewed by reading their skill files against the same nine criteria. Superpowers is the main stack:

- It is the only stack that ships plugin files for all our harnesses.
- It has the strongest gates for proving that work is done.
- It is versioned and tested.

The others supply single skills only:

| Stack | Why not the main stack | What we take |
| --- | --- | --- |
| Matt Pocock | Thin verification, no evals, closed to contributions, a competing workflow | `grilling` and `to-tickets`, which are already installed. `code-review` is left out: it is not manual-only upstream and competes with `pre-push-review` |
| pstack | Cursor-first, router-dependent, too autonomous | Only `benchmark-checklist`. `interrogate` runs steps from pstack's `arena` skill, and `create-verification-skill` writes into `.cursor/skills` |
| gstack | 152 MB runtime, Claude-only in practice, ships without asking | Nothing. `careful`, `freeze` and `write-skill` call gstack's own tools at `$HOME/.claude/skills/gstack/`, so they break as standalone copies |
| Karpathy | One page of guidance, not a stack | Four principles, rewritten in our own words in `rules/core.md` |

The gstack `office-hours` questioning text is rewritten into `grilling` guidance or `rules/`, not installed.

## Two delivery paths

### 1. Superpowers: a linked whole plugin

Every harness installs Superpowers from upstream through its own plugin system. Updates flow natively. Few of its skills are turned off, so harnesses that can't turn off single plugin skills lose little.

| Harness | Install | Updates |
| --- | --- | --- |
| Claude Code | NixKit marketplace entry with `source: github`, no `version` | When the installer runs `--plugins` again (`claude plugin update`); `autoUpdate` is not set |
| Codex | NixKit marketplace entry | When the installer runs `--plugins` again (`codex plugin marketplace upgrade`) |
| OpenCode | `plugins: ["superpowers@git+https://github.com/obra/superpowers.git"]` | Checked every 24 h |
| Hermes | `hermes plugins install obra/superpowers --enable` | `hermes plugins update`, when the installer runs `--plugins` again |
| Grok | NixKit marketplace (Grok reads Claude-format marketplaces) | At session start |
| AGY | A local checkout inside `~/.gemini/config/`, listed as a `skills.json` entry (not a plugin). Git plugin installs are copies with no update command, and plugin skills ignore `exclude` | `git pull --ff-only`, when the installer runs `--plugins` again. The daily job runs in GitHub Actions and changes no machine |

### 2. Other stacks: a pinned, curated list

The cherry-picked skills are installed as skill folders from their pinned entries in `sources.json` (repo, path and commit). The installer's lock records the content hash. This works the same on every harness and is a true allowlist.

A scheduled GitHub Action runs once a day:

1. Finds the latest upstream commit for each listed skill.
2. If a skill's content changed, updates the lock and opens a PR that shows the text change.
3. Runs the [checks](#checks).
4. Opens the PR and leaves it for review. The repository ruleset requires PR review, both CI checks and extra approval for unattributed changes, so merging without a human depends on a decision recorded in Task 8.

It uses no model. Reverting the PR undoes the update.

## Curation file

One file in NixKit, `sources.json`, is the only place where skills are chosen. It gains one `plugin` entry for Superpowers. No separate `curation.json` is created.

It holds:

- the Superpowers skills turned off, per harness;
- the cherry-picked skills from the other stacks, with their source;
- the harness scope of each skill.

The installer translates it into each harness's own config:

| Harness | Where a skill is turned off | Limits |
| --- | --- | --- |
| Claude Code | Deny rule `Skill(superpowers:<name>)` in settings | Blocks invocation, but the description still loads |
| Codex | `[[skills.config]] name = "superpowers:<name>" enabled = false` in `~/.codex/config.toml` | User scope only |
| OpenCode | `permissions` deny rule for the skill; wildcards work | None. Tested: hides plugin skills from the model, and loading one fails with "Permission denied" |
| Hermes | `skills.disabled: [superpowers:<name>]` per profile | Exact names only |
| Grok | `[skills] disabled = [...]` in `~/.grok/config.toml` | User scope only |
| AGY | `exclude` on the Superpowers entry in `~/.gemini/config/skills.json` | Tested: per-entry `exclude` works. Top-level `exclude` does not hide plugin skills, so Superpowers is not installed as an AGY plugin. No wildcards |

Turning off a Superpowers skill hides it, but the Superpowers bootstrap tells the model where the skill files are, so a model can still read one directly. The instruction files therefore name the turned-off skills as not to be used.

## Step ownership

Superpowers owns the workflow: brainstorming, plans, building, verifying and finishing. Every other skill supplies a single step. A skill that does not own its step is left out or marked manual-only.

| Step | Owner | Left out or manual-only |
| --- | --- | --- |
| Testing an idea or plan | Matt `grilling` | gstack `office-hours`, `plan-*-review` |
| Splitting work into tickets | Matt `to-tickets` | — |
| TDD | Superpowers `test-driven-development` | Matt and pstack `tdd` |
| Debugging | Superpowers `systematic-debugging` | Matt `diagnosing-bugs` |
| Review | `pre-push-review`, with Codex as the second model | Matt `code-review`, pstack `interrogate` and gstack `review` left out |
| Ship | Superpowers `finishing-a-development-branch` and `pre-push-review` | gstack `ship`, `land-and-deploy`; Matt `pr` |
| Verifying the real app | **Open** | pstack `create-verification-skill` left out |
| Guardrails | **Open** | gstack `careful`, `freeze` and Matt `git-guardrails-claude-code` left out. gstack's guards block only on Claude Code and Codex anyway |
| Writing skills | Superpowers `writing-skills` | gstack `write-skill` and `skillify` |
| Principles | `rules/core.md` | pstack `principle-*` |
| Retro | **Open** | gstack `retro` or Matt `retro` |
| Browser QA | **Open:** `playwright-cli` or `agent-browser` | gstack `qa`, `browse` |

## Checks

These are enforced in code, in CI on every PR and in the daily job:

1. No two active skills share a name.
2. No step in the ownership table has a second auto-triggering skill.
3. Every skill in `sources.json` still exists upstream under the same name.
4. A new upstream skill in a linked plugin is reported and added to the turned-off list until someone decides otherwise.
5. Skill files stay within a size limit, so a skill that suddenly doubles is flagged.
6. Prompt-injection scan: invisible Unicode, new links and new scripts in changed skill files are flagged for a human.
7. Frontmatter is valid.

## Nix OS dependency

The Nix OS refactor (Phase 0 plan, tracking issue its-nix/os#191) makes T3 Code the only orchestrator. Its `deploy/packs` mounts one read-only skill copy into every harness's skill folder on the T3 host (capability R1, verified).

Changes:

- The curated list moves from Nix OS `deploy/packs/packs.json` into NixKit `sources.json`. The installer's lock stays a local, git-ignored file. Nix OS reads it from a NixKit release.
- The T3 host installs Superpowers as a plugin per harness, as on the Mac, and mounts the pinned skills through `deploy/packs`.
- The `nix-master` skill and the factory rules live in NixKit.
- Nix OS docs drop Paperclip.

The Nix OS changes are separate PRs in that repository, sequenced with its refactor phases.

## Factory rules

The T3 master agent and CI enforce these. They are a draft based on talks by Lauren Tan, Dex Horthy, Nick Nisi and others:

1. Every correction becomes a check.
2. Gates between steps are code.
3. Every claim comes with evidence.
4. A reviewer never reviews its own work, and checks against a contract written before the code.
5. The plan's size matches the cost of being wrong.
6. Keep the codebase clean; lint bans risky patterns.
7. No slop.
8. A skill must beat no skill in evals.
9. A retro after every run.
10. Use the cheapest capable model, and escalate when it fails.
11. Steps run one after another, each with a fresh context.
12. Humans decide what; agents decide how.

They live in `rules/` and stay under the 12 KB limit.

## Non-coding skills

- Market research and growth skills already exist and stay.
- Media buying: candidates are AgriciDaniel `claude-ads` and coreyhaines31 paid-ads. **Open:** a security review before adding.
- Nevo's Brain (`https://mcp.nevo.md/mcp`) is a remote OAuth MCP server. NixKit does not provision MCP servers, so it is documented as a connector each person adds.

## Open items

1. Confirm that a relative `skills.json` entry in the personal `~/.gemini/config/` works the way the workspace test did. An absolute path outside the workspace did not load in testing.
2. The owners for retro and browser QA.
3. Grok's native X tools and AGY's YouTube and Nano Banana tools. Verify in each CLI.
4. Which media-buying skills pass a security review.
5. How to tone down the Superpowers bootstrap so NixKit rules and skills take precedence, without forking.

## Migration

1. Approve this design.
2. Recheck open item 1 at the start of the build.
3. Write the implementation plan with `writing-plans`.
4. Add the `plugin` entry to `sources.json`, then build the installer translation and the checks.
5. Add the daily update job.
6. Move Nix OS packs to read from NixKit.
7. Retire the code in `install.mjs` that nothing uses any more.
