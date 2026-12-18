# Cross-harness skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Install Superpowers as a plugin at the approved commit on every harness, keep the other skills as pinned copies, turn skills off on every harness from one file, and open a daily PR that moves the pins forward.

**Architecture:** `sources.json` stays the single curation file. It gains one `plugin` entry for Superpowers, next to the existing pinned copy entries. Two new pure modules translate that entry: `plugins.mjs` builds each harness's install or update commands, and `harness-config.mjs` rewrites each harness's config so the turned-off skills are hidden. `install.mjs` gets a `--plugins` action that runs both and removes the old Superpowers copies. `scripts/check-skills.mjs` and `scripts/update-skills.mjs` enforce the checks in CI and in a daily workflow.

**Tech Stack:** Node 24.22.1 ESM with no dependencies, `node:test`, git, `gh`, GitHub Actions. The checks also use Ruby's bundled YAML parser.

**Spec:** `docs/superpowers/specs/2026-12-14-cross-harness-marketplace-design.md`

> [!IMPORTANT]
> This plan is built. Where a task differs from [Changes made while building](#changes-made-while-building), the changes are right.

## Global Constraints

- No npm dependencies. JSON is parsed with `JSON.parse`; TOML and YAML are written only as managed text blocks, never parsed.
- A managed block starts with `# >>> nixkit superpowers` and ends with `# <<< nixkit superpowers`. It is always the last thing in the file.
- Without `--apply`, the installer prints its plan and changes nothing. This rule is existing behaviour and applies to `--plugins` too.
- Existing conflicting files and links are never replaced. The installer stops with a message that says what to move.
- NixKit does not provision MCP servers.
- Never weaken repository approval rules or required checks to make an automatic merge pass.
- The rulebook `rules/core.md` stays within 12 KB.
- Pi is not one of the six harnesses. After Task 2 it no longer receives Superpowers skills. Record this in the README.

## Review Focus

1. **A harness config the user already edited by hand.** For example, a Grok `config.toml` with its own `[skills]` table, or an OpenCode `opencode.json` with comments. Expected: for Codex, Grok and Hermes, the file stays as it is and the installer prints the names to turn off there. For JSON with comments it stops and names the file. It must not write invalid TOML, YAML or JSON. Tested in Task 4.
2. **Running the installer twice.** Expected: the second run changes no config, and a managed block appears at most once. Tested in Task 4.
3. **A Superpowers skill folder that is a real directory, not a NixKit link.** Expected: it is left alone with a warning, never deleted. Tested in Task 5.
4. **An upstream repo that renames or deletes a pinned skill.** Expected: the ref is not moved. If other pins moved, their PR is flagged; if none did, the run fails and its summary page names the skill. Tested in Task 7.
5. **Hidden Unicode or a new script in an upstream update.** Expected: the PR is flagged and never merged automatically. Tested in Task 6.

---

### Task 1: Update the design doc with the build findings

**Files:**
- Modify: `docs/superpowers/specs/2026-12-14-cross-harness-marketplace-design.md`

- [ ] **Step 1: Record these findings in the spec**
  - "Stack choice" table, "What we take" column:
    - gstack: nothing. `careful`, `freeze` and `write-skill` call gstack's own tools at `$HOME/.claude/skills/gstack/`, so they break as standalone copies.
    - pstack: only `benchmark-checklist`. `interrogate` runs steps from pstack's `arena` skill, and `create-verification-skill` writes into `.cursor/skills`.
    - Matt Pocock: `grilling` and `to-tickets` are already installed. `code-review` is not manual-only upstream and competes with `pre-push-review`, so it is left out.
  - "Step ownership": set "Verifying the real app" and "Guardrails" to **Open**, and set "Writing skills" to Superpowers `writing-skills` alone.
  - "Curation file": rename it to `sources.json`. It gains one `plugin` entry; no separate `curation.json` is created.
  - "Two delivery paths, 2": the daily job opens PRs. The repository ruleset requires PR review, both CI checks and extra approval for unattributed changes, so merging without a human depends on a decision recorded in Task 8.

- [ ] **Step 2: Commit**

```bash
git add docs/superpowers/specs/2026-12-14-cross-harness-marketplace-design.md
git commit -m "Record the standalone-copy findings in the cross-harness design"
```

### Task 2: Add the plugin entry to `sources.json`

**Files:**
- Modify: `install.mjs:992-1003` (source validation), `install.mjs` exports
- Modify: `sources.json`
- Modify: `tests/sources.test.mjs` (tests at lines 173 and 403 change; see below)
- Test: `tests/plugin-source.test.mjs`

**Interfaces:**
- Produces: `export function validateSources(sources: unknown[]): { copies: Source[], plugin: PluginSource | null }` in `install.mjs`. It throws `Error` with the existing messages for copy entries.
- Produces: `PluginSource = { plugin: 'obra/superpowers', skills: string[], disabled: string[], observed: string }`. `skills` is every upstream skill name known to NixKit, `disabled` is a subset of `skills` turned off on every harness, and `observed` is the 40-character upstream commit last seen by the update job.

- [ ] **Step 1: Write the failing tests in `tests/plugin-source.test.mjs`**
  - `accepts one plugin entry`: `validateSources([...copies, plugin]).plugin.skills.length === 15`.
  - `rejects a second plugin entry`: throws `/only one plugin entry/`.
  - `rejects disabled names outside skills`: `disabled: ['nope']` throws `/disabled skill nope is not in skills/`.
  - `rejects a copied name that the plugin also provides`: a copy entry with `brainstorming` throws `/brainstorming is provided by both/`.
  - `rejects a malformed observed commit`: `observed: 'abc'` throws `/observed must be a 40-character commit/`.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/plugin-source.test.mjs`
Expected: FAIL, `validateSources` is not exported.

- [ ] **Step 3: Extract the loop at `install.mjs:996-1003` into `validateSources`, and add the plugin rules above**

Accept the plugin entry only with exactly the keys `plugin`, `skills`, `disabled` and `observed`. `main()` calls `validateSources` and continues with `copies` only, so copy installs ignore the plugin entry.

- [ ] **Step 4: Change `sources.json`**
  - Remove the `obra/superpowers` copy entry.
  - Remove the `NousResearch/hermes-agent` entry that provides `systematic-debugging` and `test-driven-development`.
  - Add the plugin entry with the 15 skill folder names under `skills/` at upstream HEAD (currently `522986d`). Set `disabled: []` and `observed` to the full HEAD commit.
  - Add `{ "repo": "cursor/plugins", "ref": "ff7fef59d8ac8536d08708e1478b23a7877165bb", "path": "pstack/skills", "skills": ["benchmark-checklist"] }`.

- [ ] **Step 5: Update the existing source tests**
  - `tests/sources.test.mjs:173` ("…the selected debugging and TDD providers"): assert that `systematic-debugging` and `test-driven-development` are in `plugin.skills` and in no copy entry.
  - `tests/sources.test.mjs:403` ("…selects 99 globally unique names"): copy names are 85 and unique; plugin names are 15; the two sets don't overlap.
  - Update the baseline fixture `tests/fixtures/sources-origin-main.json` only if a test compares against it for the changed entries. Keep the old pins of every other entry identical.

- [ ] **Step 6: Run all tests**

Run: `node --test tests/*.test.mjs`
Expected: PASS.

- [ ] **Step 7: Commit** `install.mjs sources.json tests/` with the message "Move Superpowers from pinned copies to a plugin entry".

### Task 3: Marketplace entries and per-harness plugin commands

**Files:**
- Create: `.claude-plugin/marketplace.json`
- Modify: `.agents/plugins/marketplace.json`
- Create: `plugins.mjs`
- Test: `tests/plugins.test.mjs`

**Interfaces:**
- Consumes: `PluginSource` (Task 2).
- Produces: `export function pluginCommands(agent: Agent, plugin: PluginSource, state: { installed: boolean, prefix: string }): string[][]`, where each inner array is one argv. `Agent` is `'claude-code' | 'codex' | 'opencode' | 'hermes' | 'grok' | 'agy'`; any other agent returns `[]`.

- [ ] **Step 1: Confirm each CLI's exact flags** by running `--help` (read-only) for `claude plugin`, `codex plugin`, `opencode plugin`, `hermes plugins`, `grok plugin`. Where a flag below differs, use the CLI's own spelling and note it in the test.

- [ ] **Step 2: Write the failing tests.** Each test asserts the exact argv list.

| Agent | Not installed | Installed |
|---|---|---|
| claude-code | `claude plugin marketplace add its-nix/kit --scope user`, `claude plugin install superpowers@nixkit --scope user` | `claude plugin marketplace update nixkit`, `claude plugin update superpowers@nixkit` |
| codex | `codex plugin marketplace add its-nix/kit`, `codex plugin add superpowers@nixkit` | `codex plugin marketplace upgrade nixkit` |
| opencode | `[]` (the plugin is a config entry; see Task 4) | `opencode plugin update superpowers` |
| hermes | `hermes plugins install obra/superpowers --enable` | `hermes plugins update superpowers` |
| grok | `grok plugin install obra/superpowers --trust` | `grok plugin update superpowers` |
| agy | `git clone https://github.com/obra/superpowers <prefix>/.gemini/config/vendor/superpowers` | `git -C <prefix>/.gemini/config/vendor/superpowers pull --ff-only` |
| pi | `[]` | `[]` |

- [ ] **Step 3: Run to verify they fail**, then implement `pluginCommands` in `plugins.mjs`, then run again.

Run: `node --test tests/plugins.test.mjs`
Expected: FAIL first, PASS after.

- [ ] **Step 4: Add the marketplace entries**
  - `.claude-plugin/marketplace.json`: `name: "nixkit"`, plugins `nixkit` (`source: "./"`) and `superpowers` (`source: { "source": "github", "repo": "obra/superpowers" }`, no `version`).
  - `.agents/plugins/marketplace.json`: add `superpowers` with `source: { "source": "url", "url": "https://github.com/obra/superpowers.git" }`.
  - Add a test in `tests/plugins.test.mjs`: both files parse, both list `superpowers`, and neither sets `version` or `sha` for it.

- [ ] **Step 5: Check whether Grok already loads the Claude plugin.** Grok follows Claude's `enabledPlugins`. After Task 5's `--plugins --apply` for `claude-code` on a test prefix, run `grok inspect --json` and look for `superpowers` skills. If they appear, change the `grok` row to `[]` in both states and record why in a comment in `plugins.mjs`.

- [ ] **Step 6: Commit** `.claude-plugin/ .agents/plugins/ plugins.mjs tests/plugins.test.mjs` with the message "Add the Superpowers marketplace entries and per-harness plugin commands".

### Task 4: Per-harness config writer

**Files:**
- Create: `harness-config.mjs`
- Test: `tests/harness-config.test.mjs`

**Interfaces:**
- Consumes: `PluginSource` (Task 2).
- Produces: `export function renderHarnessConfig(agent: Agent, current: string | null, plugin: PluginSource, prefix: string): { file: string, text: string } | null`. It is pure, returns `null` for agents with nothing to write, and throws `Error` naming the file and key when the existing content can't be merged safely.

The files and content per agent:

| Agent | File | Content |
|---|---|---|
| claude-code | `<prefix>/.claude/settings.json` | Merge JSON: keep every `permissions.deny` entry that doesn't start with `Skill(superpowers:`, then append `Skill(superpowers:<name>)` for each disabled name |
| codex | `<prefix>/.codex/config.toml` | A managed block of `[[skills.config]]` tables with `name = "superpowers:<name>"` and `enabled = false` |
| opencode | `<prefix>/.config/opencode/opencode.json` | Merge JSON: make sure `plugins` contains `superpowers@git+https://github.com/obra/superpowers.git`; remove `permissions` entries with `action: "skill"` whose resource is a plugin skill; append `{ action: "skill", resource: <name>, effect: "deny" }` for each disabled name |
| hermes | `<prefix>/config.yaml` | A managed block with `skills:` and `  disabled: [superpowers:<name>, …]`; throw if a `skills:` line exists outside the block |
| grok | `<prefix>/.grok/config.toml` | A managed block with `[skills]` and `disabled = ["superpowers:<name>", …]`; throw if a `[skills]` header exists outside the block |
| agy | `<prefix>/.gemini/config/skills.json` | Merge JSON: replace or add the entry `{ path: "vendor/superpowers/skills", exclude: [<name>, …] }`, using bare names |

When the disabled list is empty, the managed block or entry is still written, empty, so that names removed from the list are re-enabled.

- [ ] **Step 1: Write the failing tests.** For each agent:
  - `<agent>: writes to an absent file` checks the exact `text` with `disabled: ['writing-skills']`.
  - `<agent>: keeps unrelated content` uses a fixture with one unrelated user setting; it survives byte-for-byte.
  - `<agent>: second run is a no-op` checks that `renderHarnessConfig(a, render(a, x).text, …).text === render(a, x).text`.

  Error cases:
  - `opencode: rejects JSONC` throws `/opencode.json has comments; merge these settings by hand/`.
  - `grok: rejects an existing [skills] table` throws `/\[skills\] already exists in .*config.toml/`.
  - `hermes: rejects an existing skills key` throws `/skills: already exists in .*config.yaml/`.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/harness-config.test.mjs`
Expected: FAIL, the module is missing.

- [ ] **Step 3: Implement `renderHarnessConfig`.** For TOML and YAML, remove any existing managed block, trim trailing newlines, and append the new block followed by one newline.

- [ ] **Step 4: Run to verify they pass**, using the Step 2 command. Expected: PASS.

- [ ] **Step 5: Commit** `harness-config.mjs tests/harness-config.test.mjs` with the message "Write per-harness skill-disable config from the plugin entry".

### Task 5: The `--plugins` installer action

**Files:**
- Modify: `install.mjs`: `help()` at lines 31-55, `parse()` at lines 57-80 and `main()`
- Test: `tests/install.test.mjs` (add cases), using the existing temp-prefix helpers in that file

**Interfaces:**
- Consumes: `validateSources` (Task 2), `pluginCommands` (Task 3), `renderHarnessConfig` (Task 4).
- Produces: `export function retiredLinks(agent: Agent, names: string[], prefix: string): { remove: string[], keep: string[] }`. A path goes in `remove` only if it is a symlink resolving to `<repo>/.agents/skills/<name>`. For Hermes, a path goes in `remove` only if its `directoryHash` equals the lock's `sha256` for that name. Every other existing path goes in `keep`.

- [ ] **Step 1: Write the failing tests**
  - `--plugins dry run prints commands and config files and writes nothing`: the temp prefix is unchanged afterwards.
  - `--plugins --apply removes NixKit links to retired Superpowers copies`: a symlink to `<repo>/.agents/skills/brainstorming` is removed.
  - `--plugins --apply keeps a user's own brainstorming folder and warns`: a real directory stays, and stderr matches `/kept .*brainstorming: not a NixKit link/`.
  - `--plugins --apply writes the harness config`: `<prefix>/.codex/config.toml` contains the managed block.
  - `--plugins` runs commands through an injectable runner. Add `NIXKIT_PLUGIN_RUNNER=echo` support so tests record argv without calling real CLIs.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/install.test.mjs`
Expected: the new cases FAIL.

- [ ] **Step 3: Implement**
  - Add `--plugins` to `parse()` and `help()`. Help text: `--plugins  Install or update the Superpowers plugin and write skill-disable config for selected agents`.
  - The plugin is installed for an agent if that agent's config already references it. For agy and hermes, check that `vendor/superpowers` exists or that `hermes plugins list` shows it.
  - Order for each agent: remove the retired links, run the plugin commands, then write the config.

- [ ] **Step 4: Run all tests**

Run: `node --test tests/*.test.mjs`
Expected: PASS.

- [ ] **Step 5: Smoke test on this Mac.** Run `./install.sh --plugins --agent codex` with no `--apply`. Expected: it prints the codex commands and `~/.codex/config.toml`, and nothing changes. Do not run `--apply` on the real home without the user's go-ahead.

- [ ] **Step 5b: Recheck the AGY personal entry (spec open item 1).** Until this check passes, `--plugins` keeps the old AGY links. Apply `./install.sh --apply --plugins --agent agy --prefix "<empty test home>"`, ask the user to sign in there with `HOME=<empty test home> agy login`, then ask `agy` in that home to list skills whose names contain `brainstorming`. Expected: one entry, from `<empty test home>/.gemini/config/vendor/superpowers/skills`. Repeat the check in AGY's app, then add one Superpowers name to `disabled`, rerun `./install.sh --apply --plugins --agent agy --prefix "<empty test home>"`, and check that both the command line and the app hide it. Only when all of this passes, let the installer remove AGY links like the others. (2026-12-18: the command-line listing passed in the real home; the app and `exclude` checks are still open, so the installer keeps the AGY links.) If none loads, stop and report. Do not switch AGY to a plugin install, because plugin skills ignore `exclude`.

- [ ] **Step 6: Commit** `install.mjs tests/install.test.mjs` with the message "Add the --plugins action".

### Task 6: Skill checks

**Files:**
- Create: `ownership.json`
- Create: `scripts/check-skills.mjs`
- Test: `tests/check-skills.test.mjs`
- Modify: `.github/workflows/ci.yml` (add a step after "Run tests")

**Interfaces:**
- Consumes: `validateSources` (Task 2).
- Produces:
  - `export function checkCuration(sources, ownership): string[]`, which returns findings (empty means pass).
  - `export function scanSkillChange(name: string, before: Map<string,string> | null, after: Map<string,string>): string[]`, where each map is relative path to file text.

- [ ] **Step 1: Write `ownership.json`** from the spec's step table, as `[{ "step": "...", "owner": "...", "excluded": ["..."] }]`. A row marked Open gets an empty owner list, so its left-out skills are still checked: `Verifying the real app`, `Guardrails` and `Browser QA`. Leave out only `Retro`, until its owner is chosen.

- [ ] **Step 2: Write the failing tests**
  - `checkCuration` finds `excluded skill diagnosing-bugs is active for step Debugging` when a copy entry adds it.
  - `checkCuration` finds `excluded skill create-verification-skill is active for step Verifying the real app` when a copy entry adds it.
  - `checkCuration` finds `owner systematic-debugging is not active` when it is put in `disabled`.
  - `scanSkillChange` flags each of these, with a message naming the file:
    - a zero-width character (U+200B, U+2060, U+FEFF) or a direction control (U+202A to U+202E);
    - an `https://` link not present before;
    - a new file that is not `.md`;
    - `SKILL.md` frontmatter whose `name` differs from the folder name, or without a `description`;
    - `SKILL.md` more than 50% longer in words than before.
  - `scanSkillChange` returns `[]` for an ordinary wording edit.

- [ ] **Step 3: Run to verify they fail, implement, then run to verify they pass**

Run: `node --test tests/check-skills.test.mjs`
Expected: FAIL first, PASS after.

- [ ] **Step 4: Add the CLI entry and the CI step.** `node scripts/check-skills.mjs` runs `checkCuration` on the repo's `sources.json` and `ownership.json`, prints the findings, and exits 1 if there are any. Add the CI step `Check skill curation` that runs `node scripts/check-skills.mjs`.

- [ ] **Step 5: Commit** `ownership.json scripts/check-skills.mjs tests/check-skills.test.mjs .github/workflows/ci.yml` with the message "Check skill ownership and scan upstream skill changes".

### Task 7: Daily update script and workflow

**Files:**
- Create: `scripts/update-skills.mjs`
- Create: `.github/workflows/update-skills.yml`
- Test: `tests/update-skills.test.mjs`, using local bare git repos made in a temp dir as upstreams

**Interfaces:**
- Consumes: `validateSources` (Task 2), `scanSkillChange` (Task 6), `directoryHash` from `install.mjs` (export it).
- Produces: `export async function updateSources(sources, { resolveUrl: (repo) => string }): Promise<{ sources, report: string[], flagged: boolean }>`. Tests point `resolveUrl` at the local bare repos.

- [ ] **Step 1: Write the failing tests**
  - `moves a copy ref when a listed skill changed`: the new `ref` is the upstream HEAD, the report names the skill, and `flagged` is false.
  - `keeps the ref when nothing listed changed`: `sources` is unchanged even though upstream HEAD moved.
  - `flags and keeps the ref when a listed skill is missing upstream`: the report matches `/benchmark-checklist no longer exists/`.
  - `adds a new upstream plugin skill to skills and disabled`: the report matches `/new upstream skill zz-new is turned off/`, and `flagged` is true.
  - `updates observed when the plugin upstream moved`: `observed` equals the new HEAD.
  - `flags when scanSkillChange returns findings`: `flagged` is true.

- [ ] **Step 2: Run to verify they fail, implement, then run to verify they pass**

Run: `node --test tests/update-skills.test.mjs`
Expected: FAIL first, PASS after.

Use `git ls-remote <url> HEAD` for HEAD. For each changed repo, fetch the old and new commits with `git fetch --depth 1 origin <sha>` into a temp repo and read the listed folders with `git archive` or `git show`.

- [ ] **Step 3: Write `.github/workflows/update-skills.yml`**
  - Triggers: `schedule: cron "17 4 * * *"` and `workflow_dispatch`.
  - Permissions: `contents: write`, `pull-requests: write`.
  - Steps:
    1. Check out the repo.
    2. Set up Node 24.22.1, with the same pinned actions as `ci.yml`.
    3. Run `node scripts/update-skills.mjs`, which writes `sources.json` and `update-report.md`.
    4. If there is a diff, push branch `bot/update-skills-<date>` and run `gh pr create`. Use `update-report.md` as the body and add the label `needs:review` when `flagged`.
  - No step merges. Merging is decided in Task 8.

- [ ] **Step 4: Validate the workflow syntax.** Run `node -e "…"`, a YAML-free check that the file has `on:`, `schedule` and `permissions`. If `actionlint` is installed, run `actionlint` instead. Expected: no errors.

- [ ] **Step 5: Commit** `scripts/update-skills.mjs tests/update-skills.test.mjs .github/workflows/update-skills.yml install.mjs` with the message "Open a daily PR that moves skill pins forward".

### Task 8: Merge policy decision (stop and ask)

The ruleset on `main` requires a PR, both CI checks, and extra approval for unattributed changes. PRs opened with `GITHUB_TOKEN` start CI only after a person approves the waiting run (see "Tasks 7 and 8" below). Automatic merging therefore needs a permission change, and the user has to decide it.

- [ ] **Step 1: Ask the user to choose one option, and do nothing until they answer.**
  - **A. Human merge (no change).** The bot opens the PR and a person merges it. This is what Task 7 ships.
  - **B. Bot identity.** Create a GitHub App whose token opens the PR, so CI runs. Add the app as a bypass actor only for the unattributed-change approval, and enable `gh pr merge --auto --squash` when `flagged` is false. This creates a credential and changes approval rules.
- [ ] **Step 2: If B is chosen,** implement it in `update-skills.yml` and document the app in `README.md`. Commit with the message "Merge unflagged skill updates automatically".

### Task 9: Rules and docs

**Files:**
- Modify: `rules/core.md`, `README.md`, `docs/skills-only-plugin.md`
- Test: `tests/rules.test.mjs` (existing)

- [ ] **Step 1: Add Karpathy's four principles to `rules/core.md`, in our own words, and only where they are missing.** The principles are: state assumptions and ask when unclear; the minimum code for the request; touch only what the request needs; turn the task into checks and loop until they pass. Do not copy the upstream text.
- [ ] **Step 2: Run the rules tests**

Run: `node --test tests/rules.test.mjs`
Expected: PASS, and the rulebook is under 12 KB.

- [ ] **Step 3: Update the docs.**
  - `README.md`: the two delivery paths, `--plugins`, the daily PR, and that Pi no longer receives Superpowers.
  - `docs/skills-only-plugin.md`: the new marketplace entries.
- [ ] **Step 4: Commit** `rules/core.md README.md docs/skills-only-plugin.md` with the message "Document plugin delivery and add the simplicity principles".

## Out of scope

These are separate plans:

- Nix OS: read the curated list from NixKit, install the plugin on the T3 host, and drop Paperclip from the docs.
- Scheduling the daily `./install.sh --apply --plugins` run on each machine.
- Retro and browser-QA owners.
- Media-buying skills.
- Toning down the Superpowers bootstrap.
- Naming turned-off skills in `AGENTS.md`. It isn't needed while `disabled` is empty. The PR that turns a skill off adds the name, and the daily report reminds the person who merges it.

## Changes made while building

These replace the matching text in the tasks.

**Delivery**

- The work ships as three PRs, because the push gate reviews at most 200 KB: these documents, the installer (Tasks 2 to 6 and 9), and the daily update job (Task 7 and the pin check in CI).

**Task 2, sources**

- `disabled` is one list for every harness. The file gets a per-harness scope when the first scoped skill is chosen.
- Tests check the shape of a moving pin, not its exact commit. They also drop the count of 15 plugin names: plugin names must be unique, never overlap a copied name, and contain every name in `disabled`. A test runs the catalog tests on a generated update that moves every pin and adds a turned-off skill.

**Task 3, plugin commands**

- Codex runs the same commands whenever the approved commit is not yet installed and turned on, because they can repeat; otherwise it runs none. Grok's own registry file shows whether the plugin is installed. OpenCode gets `opencode plugin add` with the approved commit. Since Superpowers was pinned, it does not update by itself: the installer runs the same command again after `ref` moves. The installer reads no TOML to decide this.
- Step 5 found no reason to drop Grok's own commands. `grok plugin install obra/superpowers --trust` works in a home without Claude Code, so Grok keeps them.
- Commands run in the home that `--prefix` names. A plugin that is turned off counts as missing and is turned back on.
- Hermes commands run in the profile that `--prefix` names. The Hermes security scan blocks Superpowers today. NixKit does not override it. Old copies stay, and a new profile has no Superpowers skills; the spec describes both cases.
- AGY updates its vendor folder only when that is a clone of Superpowers, and pulls from the Superpowers URL by name.

**Task 4, config**

- NixKit owns Claude Code's `Skill(superpowers:…)` deny rules, OpenCode's `skill` rules for Superpowers skills and AGY's Superpowers entry. Each run rewrites those, including ones added by hand. The README says so, and tests check that every other rule survives.
- NixKit writes its block only when a skill is turned off, and removes it when none is. This replaces the rule that an empty block is still written.
- If a Codex, Grok or Hermes config has its own skills settings, or a layout that can't be read safely without a parser, NixKit leaves the user's text alone and prints the names to turn off by hand. This replaces stopping with an error. The user owns those entries, so a name that leaves `disabled` stays off there until the user removes it. NixKit's own block is never the user's text: if the user adds skills settings beside it, the next run removes the block, keeps the rest, and prints the names that are still turned off. So a name that left `disabled` is on again unless the user listed it. A damaged NixKit block still stops the installer, and so does a setting typed right under it.
- Acceptance cases added: a config with its own skills settings and no NixKit block stays byte for byte the same; with a block, only the block goes; a name that leaves `disabled` is gone from a NixKit block; a config edited during the run is not overwritten. The installer compares the file right before it replaces it.
- OpenCode: an existing `opencode.jsonc` is used when it holds no comments. A file with comments, under either name, stops the installer, because rewriting it would lose them. Another package named `superpowers` stops it too.
- Without `--prefix`, Claude Code paths follow `CLAUDE_CONFIG_DIR`; a value outside the home folder is refused.

- `--plugins` without `--prefix` stops when `CODEX_HOME`, `GROK_HOME`, `XDG_CONFIG_HOME` or an OpenCode config variable points a selected agent at another folder.

**Task 5, installer**

- `--plugins` checks everything first, also in a combined run, then runs the plugin commands and writes the config for each agent. If that fails in a run that also installs skills, the skills go back to their old versions. Old links go only after every selected agent has its plugin.
- A link in a shared skills folder goes only when every agent that reads the folder is selected in the same run. The installer doesn't judge from an unselected agent's config whether it has the plugin. Claude's old links inside the checkout go too. AGY's old links stay until Step 5b passes.
- The checkout's cached copies in `.agents/skills` stay. This is a decision: deleting them would silently break another home that links to them, and the installer can't know of such homes. The cost is that an agent started inside the NixKit checkout still finds the old copy, even of a skill that is turned off. The installer prints the `rm` command once the current home no longer links to the copies, and the upgrade below ends with it.
- Upgrading a home that has old links:
  1. Run `./install.sh --apply --plugins`. It selects Codex, OpenCode, Pi, Claude Code, Grok and AGY. If the CLI of one of them, other than Pi, isn't installed, nothing changes and the installer names it.
  2. To leave some out, name the others with `--agent`. The shared links in `~/.agents/skills` go only when Codex, OpenCode, Pi and Grok are all selected. Pi counts, because it reads that folder, and it has no Superpowers skills afterwards.
  3. Start each agent in a folder outside the NixKit checkout, because the checkout still holds the old copies. Check that the Superpowers skills load. Pi should list none.
  4. The installer offers to remove only unchanged old copies and names the others. If it printed an `rm` command, no link in this home uses the old copies any more. Run it when no other home links to this checkout either. While old AGY links remain, it prints none.
- Retired links are removed without dropping their lock entries.
- Rerunning `--skills` applies a moved pin when the cached copy is unmodified, and restores the old copy if the run fails. An edit made during the run is kept. Hermes copies are never overwritten; the spec says how to update one.

**Task 6, checks**

- `owner` is one name, or a list when several skills share a step in turn. `Ship` has two. A step without an owning skill, such as `Principles`, has an empty list, and only its exclusions are checked. An exclusion may hold `*`, as in `plan-*-review`.
- Ruby's YAML parser reads the frontmatter. macOS and GitHub's runners include it. Only the checks need it, not the installer.

**Tasks 7 and 8, daily update**

- The job never moves the `its-nix/kit` snapshots or skills in this repository. The installer accepts the snapshots only at one approved commit, so a person moves that pin together with the manifest, the installer and the tests.
- Task 7 first delivered the `actions: write` permission in `update-skills.yml` and a `workflow_dispatch` trigger in `ci.yml`. PR #38 removed both: see the next item.
- The job compares Git object IDs and modes, and fails when something is flagged but no pin moved. Every run puts its report on the run's summary page, so a deletion that produces no PR can still be read. It also reports when upstream changes the review template that the push gate copies.
- The job does not start CI itself. The first real run (PR #36) showed that a dispatched run does not count toward the required checks, and that GitHub opens a `pull_request` run that waits for approval, because the workflow token opened the PR. So `ci.yml` runs on `pull_request` and on pushes to `main`, and the PR text tells the reviewer to approve the waiting tests after reading the changes. The pin check compares with `origin/${GITHUB_BASE_REF}`. The owner turned on "Allow GitHub Actions to create and approve pull requests" for the organization and the repository on 2026-12-17.
- The report holds a compare link for each upstream that moves.
- CI checks every changed pin at its exact commit, and no others. It fails on a missing skill, on invalid frontmatter, and on a Superpowers skill at the new `ref` commit that `sources.json` doesn't list. It prints everything else for the reviewer.
- The daily job checks every listed skill at the newest upstream commit. A new Superpowers skill doesn't stop it: the job adds the name to `skills` and `disabled`, moves `ref`, and opens a flagged PR. (`observed` became `ref` when Superpowers was pinned; see the end of this section.)
- The job leaves the whole Superpowers entry as it is, `ref` included, and reports why, in three cases: a new name is invalid, a new name belongs to a skill that NixKit already copies, or a listed skill is gone upstream. A rename counts as gone. Other pins still move, and CI checks them as usual. Machines keep the approved Superpowers commit.
- To resume, a person edits `sources.json` in one PR: drop the gone name from `skills` and `disabled`, add the new names, remove a copy that collides, and move `ref` together with the `sha` in both marketplace files, which the tests require to match. Every new name goes into both `skills` and `disabled`, unless the reviewer decides to turn it on. So the new name of a skill that was turned off stays off, and `AGENTS.md` gets the new name in place of the old one in the same PR. If the gone skill owned a step, the same PR gives the step a new owner in `ownership.json`. Test case: upstream renames an owning skill; the entry stays the same and the run is flagged.
- A pin counts as changed when its commit, its path or its list of names changes. So a name added at the same commit is checked too.
- A retry on the same day rebuilds that day's branch from `main` and pushes it with `--force-with-lease` against the head it read, so a commit that arrives during the run is never overwritten, and only while every commit on that branch is the bot's own. If a person has added a commit, such as the `AGENTS.md` line, the run stops with an error and changes nothing. Test case: a reviewer's commit on the branch survives a retry. Otherwise it updates the open PR, or opens one if an earlier run failed before that. Its tests wait for approval again.
- Task 8 is not decided. A person merges the update PRs.

**Superpowers pinned (PR #35, decided 2026-12-17)**

- The owner chose to hold Superpowers at the approved commit instead of following upstream live. The plugin entry's `observed` became `ref`, and every harness installs that commit: Claude Code and Codex through the marketplace files on `main`, OpenCode and Grok with the commit in the plugin spec, AGY with a detached checkout. This closes the gap for new upstream skills and for edits to skills that are already on.
- Claude Code and Grok remove the old version before they install a new one. If the install fails, NixKit puts the old version back, or prints where its copy is when it cannot.
- Hermes moves an installed plugin only with `--force`, which skips its scan, so NixKit stops and prints the command.
- AGY reads `skills.json` as an object with an `entries` list. NixKit rewrites a bare list from an earlier version into that form (PR #37).
- Run the installer from an up-to-date `main`. Claude Code and Codex install the commit named in the marketplace files on GitHub's `main`, while the turned-off names come from the local `sources.json`.
- What still needs a person: a Codex, Grok or Hermes config with its own skills settings gets the printed names by hand, and `--instructions` does not cover Hermes.
