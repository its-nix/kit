# Cross-harness NixKit design

> [!WARNING]
> The installer and the daily update job are merged (PRs #33, #35 to #38). Of the [Review gate and quality contract](#review-gate-and-quality-contract), only step 1 of its build order is built (PR #30). Items marked **open** need research or a decision before implementation.

NixKit gives every harness the same curated set of skills, and a daily PR moves them to newer upstream versions after a person reviews it. Superpowers is the main stack and is installed as a whole plugin, held at the commit the owner last approved. A few skills come from Matt Pocock and pstack, through a pinned list. A daily job opens a PR to move the pins. One file in NixKit, `sources.json`, drives both paths and every harness's config.

## Goals and non-goals

Goals:

- The same skills and the same behaviour on Claude Code, Codex, OpenCode, Hermes, AGY and Grok.
- Upstream updates arrive as a daily PR. The only manual work is reviewing and merging it, then running the installer.
- Only hand-picked skills are active. Since 2026-12-17 Superpowers is held at the approved commit, the `ref` of its plugin entry in `sources.json`, on every harness. A new upstream skill, or an edit to a skill that is already on, reaches a machine only after a person merges the daily PR, updates the checkout and runs `./install.sh --apply --plugins` there. If a Codex, Grok or Hermes config there has its own skills settings, the user must also add the printed names by hand.
- Each step of the work has one owning skill, or several that run one after the other.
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
| OpenCode | Cheap Chinese models for bulk work | Core |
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
| pstack | Cursor-first, router-dependent, too autonomous | Now only `benchmark-checklist`; the [review gate](#what-we-take-from-pstack) adds `correct` later. `interrogate` runs steps from pstack's `arena` skill, and `create-verification-skill` writes into `.cursor/skills` |
| gstack | 152 MB runtime, Claude-only in practice, ships without asking | Nothing. `careful`, `freeze` and `write-skill` call gstack's own tools at `$HOME/.claude/skills/gstack/`, so they break as standalone copies |
| Karpathy | One page of guidance, not a stack | Four principles, rewritten in our own words in `rules/core.md` |

The gstack `office-hours` questioning text is rewritten into `grilling` guidance or `rules/`, not installed.

## Two delivery paths

### 1. Superpowers: a whole plugin at the approved commit

Claude Code, Codex, OpenCode and Grok install Superpowers from upstream through their own plugin systems. AGY uses a local checkout, and the Hermes scan blocks the plugin today. Each one installs the commit in `ref`, never a newer one; the daily PR moves `ref`. Run the installer from an up-to-date `main`: Claude Code and Codex take the commit from the marketplace files on GitHub's `main`, while the turned-off names come from the local `sources.json`, so a stale checkout could install a new skill without turning it off. Few of its skills are turned off, so harnesses that can't turn off single plugin skills lose little.

| Harness | Install | Updates |
| --- | --- | --- |
| Claude Code | NixKit marketplace entry with `source: github` at the approved commit | When the installer runs `--plugins` again after `ref` moved: it removes the old version and installs the new one. If that fails, it puts the old one back, or prints where its copy is when it cannot. `autoUpdate` is not set |
| Codex | NixKit marketplace entry at the approved commit | When the installer runs `--plugins` again (`codex plugin marketplace upgrade`, then `codex plugin add`). It takes the commit from the marketplace file on `main` |
| OpenCode | `opencode plugin add` with the Git URL and the approved commit | When the installer runs `--plugins` again after `ref` moved. A pinned entry does not update by itself. NixKit never runs `opencode plugin update`, which needs a background service that may belong to another home |
| Hermes | `hermes plugins install obra/superpowers --ref <ref> --enable`. Tested 2026-12-16: the Hermes security scan blocks it, and NixKit does not override the scan. See [Hermes while the scan blocks](#hermes-while-the-scan-blocks) | Hermes moves an installed plugin only with `--force`, which skips its scan, so NixKit stops and prints the command for a person to decide |
| Grok | `grok plugin install obra/superpowers@<ref> --trust`. Tested 2026-12-16 in a home without Claude Code | When the installer runs `--plugins` again after `ref` moved: it removes the old version and installs the new one. If that fails, it puts the old one back, or prints where its copy is when it cannot |
| AGY | A local checkout inside `~/.gemini/config/` at the approved commit, listed in `skills.json` as `{"entries": [{"path": "vendor/superpowers/skills", "exclude": [...]}]}` (not a plugin). AGY rejects the whole file when `entries` is missing and the file is a bare list. Git plugin installs are copies with no update command, and plugin skills ignore `exclude` | `git fetch` and a detached checkout of `ref`, when the installer runs `--plugins` again. The daily job runs in GitHub Actions and changes no machine |

#### Hermes while the scan blocks

Hermes support is limited until the scan passes or Hermes is retired:

- A profile that already has the old Superpowers, debugging and TDD copies keeps them. `--plugins` stops at the scan and removes nothing. Do not move these copies aside: the catalog no longer holds them, so `--skills` cannot bring them back.
- A new profile gets the pinned copies from `--skills` and no Superpowers skills, so it has no debugging or TDD skill from NixKit.
- A person who has read the scan's findings can install the plugin themselves with Hermes' own override. NixKit never does.

### 2. Other stacks: a pinned, curated list

The cherry-picked skills are installed as skill folders from their pinned entries in `sources.json` (repo, path and commit). The installer's lock records the content hash. This works the same on every harness and is a true allowlist.

A scheduled GitHub Action runs once a day:

1. Finds the latest upstream commit for each listed skill. It skips skills in this repository and the `its-nix/kit` snapshots: those are pinned to a reviewed commit that the installer, the manifest and the tests also name, so a person moves them by the steps in the README.
2. If a skill's content changed, moves its commit in `sources.json` and runs the [checks](#checks).
3. Opens a PR with the findings and a compare link. GitHub holds the PR's tests until a person with write access approves them at the bottom of the PR, because the workflow token opened it. The two required checks then run once.
4. Leaves the PR for a person to merge. Merging without a person is a later decision (Task 8 of the plan).

The repository setting "Allow GitHub Actions to create and approve pull requests" must be on. Without it the job pushes the branch and fails.

The daily job also moves the Superpowers `ref`, together with the same commit in both marketplace files (`.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json`), which Claude Code and Codex install from. A test fails if the three differ. The job also flags any Superpowers file that changed outside `skills/`, such as hooks, because the plugin installs those too.

If findings need a person but no commit moved, for example because a listed skill was deleted upstream, there is no PR. The run fails instead, and GitHub notifies whoever last edited the schedule. The run's summary page shows the same report that a PR would hold.

The job uses no model and changes no machine. After the merge, `./install.sh --apply --skills` fetches the new commit and records it in that machine's own lock file. It replaces the cached copy only if nobody edited it, and the linked harnesses follow.

Hermes holds separate copies, which the installer never overwrites. To update a skill that is still in `sources.json`, move the old folder in `~/.hermes/skills/` aside and run `./install.sh --apply --skills --agent hermes --skill <name>`. To roll back, revert the PR and update the checkout. Then rerun `./install.sh --apply --skills` for the linked harnesses. Only Hermes needs its old folder moved aside first.

## Curation file

One file in NixKit, `sources.json`, is the only place where skills are chosen. It gains one `plugin` entry for Superpowers. No separate `curation.json` is created.

It holds:

- the Superpowers skills turned off, as one list for every harness;
- the cherry-picked skills from the other stacks, with their source.

Choosing skills per harness is not built. The only scoping today is `--agent` and `--skill` on the installer. The scoped skills for Grok and AGY depend on [open item 3](#open-items), and the file gains a scope when the first one is chosen.

The installer translates it into each harness's own config:

| Harness | Where a skill is turned off | Limits |
| --- | --- | --- |
| Claude Code | Deny rule `Skill(superpowers:<name>)` in settings | Blocks invocation, but the description still loads |
| Codex | `[[skills.config]] name = "superpowers:<name>" enabled = false` in `~/.codex/config.toml` | User scope only |
| OpenCode | `permissions` deny rule for the skill; wildcards work | None. Tested: hides plugin skills from the model, and loading one fails with "Permission denied" |
| Hermes | `skills.disabled: [superpowers:<name>]` per profile | Exact names only |
| Grok | `[skills] disabled = [...]` in `~/.grok/config.toml` | User scope only |
| AGY | `exclude` on the Superpowers entry in `~/.gemini/config/skills.json` | Tested in a workspace `skills.json`: per-entry `exclude` works. Not yet confirmed for the personal file or the app ([open item 1](#open-items)). Top-level `exclude` does not hide plugin skills, so Superpowers is not installed as an AGY plugin. No wildcards |

NixKit owns every Claude Code rule that starts with `Skill(superpowers:`, every OpenCode `skill` rule for a Superpowers skill, and the AGY entry for its Superpowers folder. Each run rewrites them from `sources.json`, so a rule of that kind added by hand does not last; add the name to `disabled` instead. Every other setting is left alone. In Codex, Grok and Hermes, NixKit owns only its marked block, and writes it only when a skill is turned off.

If a Codex, Grok or Hermes config already has skills settings of its own, NixKit leaves them alone and prints the names to turn off there. The user owns those entries: to turn a skill on again, remove it from `sources.json` and from that config.

Turning off a Superpowers skill hides it, but the Superpowers bootstrap tells the model where the skill files are, so a model can still read one directly. So whoever merges a PR that turns a skill off first adds its name to `AGENTS.md`, in that PR, as not to be used. The daily report reminds them. Until that text reaches a machine, a model there can still open the hidden skill's file.

NixKit's `AGENTS.md` reaches an agent's global instructions only through `./install.sh --apply --instructions --agent <name>`, which links to the checkout's file, so later changes follow the checkout. That command does not cover Hermes: there the user adds the line to the profile's instructions by hand. If an agent already has a different global instruction file, that command stops without changing it, and the user adds the line there by hand. The PR that turns the skill on again also removes its name from `AGENTS.md`, and users remove any line they added by hand.

A skill that owns a step can't just be turned off: CI fails until `ownership.json` names another active owner for the step, or none. Change both files in one PR.

## Step ownership

Superpowers owns the workflow: brainstorming, plans, building, verifying and finishing. Every other skill supplies a single step. A skill that does not own its step is left out or marked manual-only. `ownership.json` holds this table for CI. A step may have several owning skills when they run one after the other, as in Ship, and then each must be active. A row without an owning skill has an empty owner list there, and only its left-out skills are checked. Retro is not in the file until its owner is chosen.

| Step | Owner | Left out or manual-only |
| --- | --- | --- |
| Testing an idea or plan | Matt `grilling` | gstack `office-hours`, `plan-*-review` |
| Splitting work into tickets | Matt `to-tickets` | — |
| TDD | Superpowers `test-driven-development` | Matt and pstack `tdd` |
| Debugging | Superpowers `systematic-debugging` | Matt `diagnosing-bugs` |
| Review | `pre-push-review`, with Codex as the second model: see [Review gate](#review-gate-and-quality-contract) | Matt `code-review`, pstack `interrogate` and gstack `review` left out |
| Ship | Superpowers `finishing-a-development-branch` and `pre-push-review` | gstack `ship`, `land-and-deploy`; Matt `pr` |
| Verifying the real app | **Open** | pstack `create-verification-skill` left out |
| Guardrails | **Open** | gstack `careful`, `freeze` and Matt `git-guardrails-claude-code` left out. gstack's guards block only on Claude Code and Codex anyway |
| Writing skills | Superpowers `writing-skills` | gstack `write-skill` and `skillify` |
| Principles | `rules/core.md` | pstack `principle-*` |
| Retro | **Open** | gstack `retro` or Matt `retro` |
| Browser QA | **Open:** `playwright-cli` or `agent-browser` | gstack `qa`, `browse` |

## Checks

These are enforced in code. CI runs the first two on every PR:

1. No two active skills share a name.
2. Every owning skill in `ownership.json` is active, and none of the skills it excludes is.

CI also checks each pin that a PR changes, at its exact new commit. The daily job checks every listed skill at the newest upstream commit:

3. The skill exists there under the same name.
4. Its frontmatter is valid YAML with a matching name and a description. Ruby's YAML parser reads it.
5. Superpowers has no skill that `sources.json` doesn't list. CI fails on one. The daily job's PR proposes it as turned off, by adding it to `skills` and `disabled`. It is off on a machine only after the steps in the [goals](#goals-and-non-goals).
6. Prompt-injection scan: invisible Unicode, new web links and new scripts in changed skill files are flagged for a person.
7. A `SKILL.md` that grows by more than half is flagged.

So a PR that leaves a pin alone doesn't learn that the skill was deleted upstream. The daily job reports that.

## Review gate and quality contract

> [!NOTE]
> Added 2026-12-15. Step 1 of the [build order](#build-order) is built and merged as PR #30; the rest is not. Lines marked *(call)* are the author's choices, not the owner's.

### Intent

Evolve the `pre-push-review` gate with the review ideas in Lauren Tan's pstack. Code and real runs judge a change first; a model judges only what they can't. A mistake found twice becomes a check. Nix OS and the venture repositories use one versioned contract instead of their own copies.

Non-goals: importing pstack as a plugin, a second review workflow beside Superpowers or Matt Pocock's, a review service, and automatic edits to rules.

### What existed before step 1

PR #30 fixed the first three rows: Codex reviews, and the template and the blocking rules ship with the gate.

| Piece | Where | Problem |
| --- | --- | --- |
| Cross-model gate | NixKit `pre-push-review` | Knows three Claude families and one OpenCode fallback. If all three families helped build a change and OpenCode Go is out of quota, the free model times out and the push is stuck. This happened on 2026-12-15 |
| Review template | Read from `~/.agents/skills/requesting-code-review/` | `--plugins --apply` removes that link when it migrates every harness that reads the folder. The gate then blocks every push |
| Blocking rules | `rules/core.md` | The reviewer sees them only if the author pastes them into the requirements |
| Risk tiers | Nix OS `automation/risk/` | Ventures can't use them. The gate ignores them and gives every change the same review |
| Attestation format | One regex in `classify.py` and one in `launch_guard.py` | Two copies of a format that NixKit owns |
| Findings | Printed on a pass; kept locally on a rejection | Nothing shows that a mistake came back |

### What we take from pstack

Read at `cursor/plugins@ff7fef59`.

| pstack skill | Decision |
| --- | --- |
| `correct` | Install as a pinned, manual-only copy. It needs no other skill. It turns a repeated mistake into architecture, a type, a lint or a test, in that order, and proves the check on a real past mistake |
| `interrogate` | Take one rule: a finding counts only when a run proves it. Not installed, because it needs `arena` and Cursor's model file |
| `blast-radius` | Take one question for high-risk changes: which fact makes this safe, and which run proves it? Not installed, because it uses `arena`, `how`, `why` and `unslop` |
| `principle-encode-lessons-in-structure` | Take its corollary: once a check enforces a rule, delete the rule's text |
| The rest | Nothing. Superpowers already owns those steps |

### How a change is judged

Each stage runs only if the one before it passed.

1. **Classify.** The risk rules give the diff a tier: low, medium or high. A file that no rule names is medium, so code in an unlisted language still gets a review. If classification fails, the tier is high.
2. **Run the checks.** The gate runs the repository's declared commands on the exact commit being pushed. A failing check stops the push before any model is called. These commands run the code under review, so they run in the same isolation as a proving review (see [Who reviews](#who-reviews)). The base commit's contract sets the permissions, never the change itself.
3. **Review**, according to the tier.

The contract version, the risk rules and the check commands come from the base commit, so a change can't weaken its own gate. A change to `quality.json` or the CI workflows is high, and runs both the old and the new check commands. The base commit's command can still run weakened tests, so the contract also names the files its checks consist of: test files, lint rules and check scripts. A change that only adds such a file keeps its tier. A change that edits or deletes one is at least medium, so a model reviews it, and the gate also runs the base version of those files against the new code. This base run is the one exception to "a failing check stops the push": a change of behaviour can make an old test fail. Then the author must give a reason in the PR description, or, on a first push that has no PR yet, in the requirements registered with the gate, and the reviewer gets the failure and that reason and decides. Without a reason the push stops. A failure of the change's own checks, or of a base file that the change didn't edit or delete, always stops it. A repository's first adoption PR has no base contract, so it is high too. Its checks run under the gate's built-in permissions, which come from the installed NixKit release and not from the PR: the isolation described in [Who reviews](#who-reviews), with no network and no exceptions. If the new contract asks for more, the owner approves that PR, and the wider permissions count from the next one.

| Tier | Example | Review |
| --- | --- | --- |
| Low | Documentation or new tests only | None. Checks only |
| Medium | Ordinary code | One independent, read-only review by a different model |
| High | Schemas, credentials, deployment, CI, the gate itself | The same review, plus a proving review: the reviewer gets its own worktree, runs the code and tries to break the change |

In NixKit, skills, `rules/` and `AGENTS.md` are never low: they are Markdown, but they change how agents behave. *(call)*

**What blocks.** Only Critical findings block. Important and Minor findings are printed with the passing review and become follow-ups. The owner decided this on 2026-12-18, replacing the rule Nix OS decided on 2026-12-15 (O5): of 603 rejected reviews, 556 had only Important findings and 21 had none that blocked. A blocking finding names the file, the line and the input that fails. In a proving review it also carries the command and its output, and the author reruns that command before acting on it. A proving review that finds nothing still names the fact that makes the change safe and the run that shows it. There are at most two rounds, and a third only when a fix added new behaviour.

### Who reviews

Superpowers supplies the review method and template. NixKit supplies reviewer choice, proof of who reviewed, and the receipt. Superpowers' final whole-branch review and the gate are the same review, run once.

- **Choice.** Prefer another vendor than the builders, otherwise another model. A model that built any part never reviews it.
- **Read-only review.** The gate starts the reviewer itself, so it works in a Git hook and outside T3 Code. Codex reviews through `codex exec` with the gate's own permission profile, `nixkit-review`. The reviewer's commands can read only the review folder and basic system files. They can't write, use the network, or read the Codex login or the home folder. Don't pass `--sandbox`: it switches the profile off, and the gate rejects a review whose session file doesn't show the profile.
- **Proving review.** Inside a T3 Code thread, the agent starts it with the native `delegate_task` (role `review`, isolation `worktree`). A Git hook can't call that tool, so the agent hands the child's session ID to the gate, and the gate checks the transcript: the exact brief, the model, the commit and the verdict. Tested 2026-12-15 with a Codex child: its session file holds the brief word for word, the model and the final answer. The first release accepts only children that ran on the same machine, because the gate reads local session files.
- **Limits of the proving review.** The tested child ran with full access to the machine. The worktree keeps its edits apart, but it isn't a sandbox, and a proving review runs the code under review. So proving reviews don't ship until that code runs isolated: a clean environment without credentials, no read access to the home folder, writes only in the worktree, and no network unless the repository's contract names it. The gate must see that isolation in the child's transcript and reject the review otherwise. The gate therefore checks that the branch did not move, and the brief treats the diff as untrusted data.
- **When a proving review is missing.** A pass prints a second line, `Proving-review:`, in the same form as `Independent-review:`. Without it, a high-tier PR fails CI unless the owner approves it through the existing `high-stakes` environment. A private repository on GitHub's Free plan has no such approval, so there the PR stays blocked. *(call)*

Both lines are honest records from the development machine, not signatures. CI can check their form, commit and models, not that the review took place. That is also true today.

### Repeated findings become checks

1. The gate saves every finding in its receipt, on a pass as well as a rejection.
2. `gate.mjs findings` lists them across branches.
3. When a kind of mistake shows up a second time, an agent or a person runs `correct` and opens a PR with the check. A person decides what counts as the same mistake. *(call)*
4. `rules/manifest.json` names what enforces each blocking rule: `review`, or the name of a check command in `quality.json`. CI fails if that check doesn't exist or didn't run. Only then does the rule leave the reviewer's prompt.

### The contract

NixKit publishes the contract with a version tag. It contains:

- the blocking rules and what enforces each one;
- the risk rules and the classifier, moved from Nix OS with their test cases, and still in Python *(call)*. Two things change: unnamed files become medium, and the paths that exist only in Nix OS move to its own `quality.json`;
- what a PR description must hold, as Nix OS requires today: acceptance criteria from medium up, a rollback plan for high, and a migration plan when stored data changes shape;
- the severity rule and the round limit;
- the `Independent-review:` line, kept byte for byte, so today's Nix OS checks still accept it;
- one reusable GitHub workflow that classifies a PR, runs its checks, verifies the description and the review lines, and reports the tier. It runs again when the description is edited.

A consuming repository adds two things: a `quality.json` with the contract version, its check commands and any extra risk rules, and a short CI job that calls the workflow at a pinned commit. Extra rules can raise a tier, never lower one. A breaking change to the line, the tiers or `quality.json` needs a new major version.

### What gets deleted

| Removed | Replaced by |
| --- | --- |
| NixKit `self-review` skill | The gate always gives the reviewer the blocking rules. This gives up the early check of uncommitted work; `AGENTS.md` already tells builders to read the rules *(call)* |
| Template lookup in `~/.agents/skills` | A pinned copy inside `pre-push-review`; the daily job reports when upstream changes it |
| OpenCode reviewer code | The Codex reviewer, once Codex has reviewed real pushes. OpenCode's role already excludes review *(call)* |
| Nix OS `automation/risk/` and its `risk` job | The contract's workflow. The `high-stakes` job and the required `verify` result stay and read the tier from it |
| Second attestation regex in Nix OS | Goes with `launch_guard.py`, which the refactor already retires |

### Guarantees that must survive

Each one keeps its current test, or gains one before its code is replaced:

1. The reviewer never helped build the change, and its identity comes from its transcript.
2. A receipt covers one exact commit, base, set of requirements, set of builders and template. It now also covers the contract version, tier and checks, so changing any of them needs a new review.
3. The reviewer sees the complete diff. Binary, submodule and oversized diffs are refused, not cut.
4. A read-only reviewer can't write, and the diff is treated as untrusted data.
5. An unreadable verdict, a missing reviewer or an unknown model blocks the push.
6. The gate runs from a copy outside the repository under review.

One guarantee changes on purpose: low-tier changes no longer get a model review. The Nix OS plan says every PR gets one, so this replaces that line of its review policy. The owner approved this on 2026-12-15.

### Build order

Three PRs in NixKit, then one in Nix OS:

1. **Unblock the gate.** Codex reviewer, template copy, blocking rules in the prompt, severity rule. It starts from `main` in a new session that uses one Claude family only, so today's gate can review it without a bypass. It merges before this branch, and before anyone runs `--plugins --apply`.
2. **Contract.** Risk rules and classifier, `quality.json`, checks before review, the reusable workflow, the version tag. NixKit is its first user.
3. **Proving review and repeated findings.** `delegate_task` evidence, saved findings, `correct`, then the deletions.
4. **Nix OS** switches to the contract and deletes its copies. Ventures follow one at a time.

### How we know it works

- A change built by all three Claude families gets a Codex review and passes the gate.
- A failing check stops the push, and no model is called.
- Old and new classifiers give the same tier for every Nix OS test case, except unnamed files, which move from low to medium.
- The Nix OS CI outcomes match before and after the switch: missing plans fail, an edited description reruns the check, and a high tier reaches `high-stakes`.
- A receipt stops counting when the contract or the checks change, even if the commit doesn't.
- A PR that edits the risk rules is still judged by the rules on its base.
- A PR that only deletes a regression test gets a model review, and the gate reports the deleted test.
- A check command that tries to read the home folder or a credential fails.
- A proving review whose transcript shows access to the home folder or the network is rejected.
- The existing Nix OS parser accepts a new `Independent-review:` line.
- A planted bug in a high-tier change comes back with a command that reproduces it, and a clean one comes back with a safety fact and its run.
- The gate works in a home folder without any Superpowers skill links.

## Nix OS dependency

The Nix OS refactor (Phase 0 plan, tracking issue its-nix/os#191) makes T3 Code the only orchestrator. Its `deploy/packs` mounts one read-only skill copy into every harness's skill folder on the T3 host (capability R1, verified).

Changes:

- The curated list moves from Nix OS `deploy/packs/packs.json` into NixKit `sources.json`. Nix OS reads `sources.json` from a NixKit release. The installer's lock stays a local, git-ignored file.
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

1. Confirm that a relative `skills.json` entry in the personal `~/.gemini/config/` works the way the workspace test did, in AGY's command line and its app, and that an `exclude`d skill stays hidden in both. **Command line confirmed 2026-12-18:** it lists the 15 Superpowers skills once. The app and the `exclude` check are still open. Until they pass, `--plugins` keeps old AGY links, and prints them so a person can remove them later. AGY may then list a skill twice. It needs a signed-in AGY, so a person has to run the check.
2. The owners for retro and browser QA.
3. Grok's native X tools and AGY's YouTube and Nano Banana tools. Verify in each CLI.
4. Which media-buying skills pass a security review.
5. How to tone down the Superpowers bootstrap so NixKit rules and skills take precedence, without forking.
6. **Decided 2026-12-17:** Superpowers is held at the commit that was last approved, and the daily PR moves it. This gives up live updates.

## Migration

An existing home keeps old Superpowers links until they can go safely, and an old link shows a skill even when the plugin's copy is turned off:

- Links in `~/.agents/skills` go only when Codex, OpenCode, Pi and Grok are selected in the same run, because all four read that folder. An upgrade of Codex alone leaves them.
- Old AGY links stay until [open item 1](#open-items) is confirmed for AGY's app as well as its command line. The check must also show that an `exclude`d skill is hidden in both.
- The cached copies in the NixKit checkout stay, and agents started in that checkout find them. Once the current home no longer links to them, the installer prints the command that removes them. Run it only when no other home links to them either.

So a skill is off in a home only when its old link is gone too. The plan lists the upgrade steps.

Build order:

1. Approve this design.
2. Recheck open item 1 at the start of the build.
3. Write the implementation plan with `writing-plans`.
4. Add the `plugin` entry to `sources.json`, then build the installer translation and the checks.
5. Add the daily update job.
6. Move Nix OS packs to read from NixKit.
7. Retire the code in `install.mjs` that nothing uses any more.
8. Build the [review gate and quality contract](#build-order). Its first PR merges before this branch.
