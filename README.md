# NixKit

The shared agent toolkit for [its-nix](https://github.com/its-nix).

A curated, skills-first setup for Codex, OpenCode, Pi, Claude Code, Grok, AGY, and Hermes. The two priorities are specification engineering and verification loops: make the intended behavior explicit, then prove the implementation satisfies it. Research, design, video, and knowledge tools support that work.

Start with reviewed skills and observe what earns its place. The catalog includes six reviewed Matt Pocock adaptations with plain skill names, the Nix-authored `nix-idea-to-mvp` workflow, and the first-party `watch` skill tracked under `skills/watch`. This repository has no separate orchestration framework or account service.

## Specification engineering

Start with the Matt Pocock-derived `grill-with-docs`, `domain-modeling`, and `to-spec` to resolve product intent, terminology, constraints, and design decisions. Use `to-tickets` and Superpowers' `writing-plans` when the agreed spec needs an execution plan. Every important requirement should have a concrete acceptance check before implementation begins.

For separate behavior and implementation documents, choose Warp's `write-product-spec` and `write-tech-spec`: numbered behavior invariants in `PRODUCT.md`, then implementation decisions and checks mapped to those invariants in `TECH.md`. This is an alternative document format to Matt's `to-spec`; choose the project's existing format instead of generating both.

[Google's Elephant-Goldfish Model](https://github.com/google/elephant-goldfish-model) is the companion for deeper design review: drafting retains project context while independent reviewers receive the document and selected sources without the earlier conversation. Use the full upstream plugin. EGM's skills depend on shared reviewer personas, standards, and harness documentation outside their own directories, so NixKit's skills-only fetcher cannot install them correctly. EGM review also requires fresh subagent contexts; a review in the drafting context does not qualify. See the [source assessment and workflow guide](docs/specification-and-verification.md).

## Verification loops

Use Superpowers' `verification-before-completion` for fresh evidence before claiming success. Use `iterate-until-verified` for substantial work that needs repeated checking and repair: agree on observable gates, build, check, fix evidenced failures, and re-run affected checks. Pair it with the selected debugging, TDD, and review skills when those activities are needed; it does not replace their methods.

Keep a requirement-to-evidence matrix. Run the repository's own checks and the real consumer path where required, and inspect rendered output for visual work. Give an independent reviewer the agreed requirements and artifacts without the implementer's self-assessment when the host supports that isolation. A missing reviewer, skipped check, or unavailable environment stays unverified.

Set a repair budget appropriate to the task, preserve the acceptance criteria while fixing failures, and report unresolved gates when progress stops. A clean review and passing local tests do not establish staging or production acceptance. The [workflow guide](docs/specification-and-verification.md) explains the selected sources, companion-plugin boundary, and verification limits.

## Capabilities

Check the first-party [capabilities skill](skills/capabilities/SKILL.md) before building infrastructure, growth tooling or quality checks. Its [catalog](skills/capabilities/catalog.json) maps 22 recurring needs across product infrastructure, business growth and engineering quality to the selected skills and the pinned open-source tools and templates that solve them. Each entry documents inputs, outputs, prerequisites, a practical example and how it was validated, and every tool carries its own status: `verified` (exercised end to end when cataloged), `venture` (running in a Nix venture repository, with the files to reuse) or `pinned` (pinned and documented, not yet exercised). `show` and `install` print these statuses and name the tools still to check. Four recipes compose them: `launch-saas`, `validate-demand`, `grow` and `production-readiness`.

```bash
node skills/capabilities/scripts/capability.mjs list            # or: list product | growth | quality
node skills/capabilities/scripts/capability.mjs show payments
node skills/capabilities/scripts/capability.mjs install launch-saas   # prints skill, tool and run-in-place commands
```

The catalog adds no runtime or framework. It selects providers: vendor skills from Supabase, Resend, Docker, Sentry, Microsoft Playwright, Trail of Bits and others, plus tools such as the SvelteKit `sv` add-ons, Better Auth, Polar, drizzle-kit, restic, GlitchTip, Supercheck, gitleaks, Semgrep and OSV-Scanner. Consumption status:

- **Any venture checkout, including MeaBeclick:** available from any NixKit checkout that includes the catalog. Run the printed `./install.sh` line from a NixKit checkout (it previews; add `--apply` to install) and the tool commands in the venture repository. MeaBeclick's deployment, monitoring and telemetry files are the cited references; the catalog changes nothing in MeaBeclick itself.
- **Nix OS profiles:** need the existing governed path. Advance the NixKit pin and `sources.json` hash in `skills/packs.json`, then propose the printed skill names for the profiles that need them; the owner approves each pack.
- **Mint:** out of scope for now. A new venture starts from the `validate-demand` or `launch-saas` recipe.

To add a capability, prefer an existing selected skill or a maintained one with a license file, a self-contained skill directory and no unpinned execution on load; vendor-maintained skills come first, and `market-research` is the one individual-maintainer selection. Pin it in `sources.json`, add the entry and per-tool statuses to the catalog with real evidence, and extend `tests/capabilities.test.mjs` when the contract changes.

`tests/integration/capabilities.sh` reproduces every `verified` tool claim from scratch (except the `cross-model-review` gate, which `tests/pre-push-review.test.mjs` exercises in CI, and Dokku, which `tests/integration/deploy-compare.sh` measures against Coolify in throwaway Lima VMs; re-run it before advancing the Dokku pin), reading each tool's pinned version and install command from the catalog and failing when a resolved version differs: the starter, migrations, Playwright flows, the verification-email loop, a Polar sandbox subscription, the restic backup and restore, the scanners, Lighthouse, dotenvx, error reporting to GlitchTip, next-forge, the market-research scripts and MeaBeclick's live monitor at a pinned commit. It needs Node.js 24, network, Docker, pnpm, jq, Google Chrome, the `market-research` skill installed in the checkout and a Polar sandbox token in `POLAR_ACCESS_TOKEN`, so it runs on demand rather than in CI. Re-run it before advancing a pinned tool version, and record the run in the pull request.

## Orchestration

The first-party [orchestration skill](skills/orchestration/SKILL.md) is the single source of guidance on when to work directly and when to use a fresh-context builder–verifier, parallel worktrees, best of N with automated evaluation, a multi-model council or specialist reviewers, how to forward the original instruction verbatim and how to compose these patterns. Direct execution is the default. It selects patterns and points to the Superpowers skills that own each method; it adds no runtime, coordinator or service. Hosts enforce only the narrow invariants; Nix OS enforces verbatim briefs, acceptance checks and cross-model review at its T3 launch and CI boundaries.

## Engineering rules

[rules/](rules/) holds the shared engineering rules. Superpowers owns independent review and remediation. The local [pre-push-review skill](skills/pre-push-review/SKILL.md) bundles the Superpowers review template and the blocking rules, asks a model that did not build the change, from another vendor when one is available, and binds its approval to the outgoing changes. Install its hook in each managed clone. Existing hook managers can call the same entry point from their pre-push chain. Hermes users can read `rules/core.md` directly.

To add a skill's principles, add one short `rules/<skill>.md`, list it in `rules/manifest.json`, and keep the whole rulebook within 12 KB (blocking rules within 6 KB). Do not copy third-party skill text into it.

## What is selected

| Area | Upstream selection |
| --- | --- |
| Specification engineering | Matt Pocock's discovery, domain modeling, specifications, and tickets; Warp's product and technical spec writers; full EGM plugin documented separately |
| Verification loops | Superpowers' evidence and review skills; Meng To's iterate-until-verified; Superpowers debugging and TDD |
| Engineering | Superpowers' planning, execution, review, verification, and skill-authoring skills, with its systematic debugging and TDD; web performance and accessibility |
| Requirements and research | Matt Pocock's setup, interviews, specifications, tickets, architecture, research, handoffs, prototyping, triage, retrospectives, teaching, and questionnaires, plus seven reviewed product-development snapshots |
| Scope and communication | Ponytail and Caveman, base skills only; STE Explain for clear technical explanations and rewrites |
| Web apps | Anthropic frontend-design; Stageshow product UI demos; Cook visual reference iteration; Vercel web-design-guidelines; agent-browser; web performance and Core Web Vitals; browser security and compatibility practices; technical SEO; accessibility; RTL design |
| Current documentation | Context7 find-docs |
| Video | First-party local-only Watch; Remotion best practices; Auto-Editor |
| Product infrastructure | Next-forge and Svelte starters; Supabase Postgres practices; Resend email practices; shadcn-svelte; Docker build and Compose patterns |
| Growth | Product-marketing context, competitor profiling, market sizing, prospecting, cold email, and A/B testing alongside the marketing skills below |
| Quality | Microsoft Playwright CLI; Sentry instrumentation; OpenTelemetry for Node; Trail of Bits Semgrep |
| Knowledge and operations | Obsidian Markdown; QMD; Google Workspace Drive/Docs; Todoist CLI; technical project management; customer research, analytics, copywriting, content strategy, conversion optimization, onboarding, pricing, launches, and social content planning |

The exact selection and its sources are in [sources.json](sources.json): the Superpowers plugin, the commit-pinned copies, and the committed first-party `watch`, `self-review`, `pre-push-review`, `orchestration` and `capabilities` trees. This includes prerequisites, the seven self-pinned snapshots, and Auto-Editor's effects, export, and transcription helpers. Equivalent accessibility, debugging, and TDD candidates are semantically deduplicated: NixKit keeps one reviewed provider for each capability.

Superpowers, including its debugging and TDD skills, comes from its plugin (see [Skill files versus plugins](#skill-files-versus-plugins)). Matt Pocock supplies 12 additional skills directly; six reviewed adaptations use the plain names from the pinned NixKit snapshot source. Warp's two spec writers, Meng To's verification loop, Stageshow, Cook, and STE Explain use exact revisions and repository subpaths where needed, recorded in `sources.json`. Stageshow includes its React kit and examples; its project dependencies are installed separately when used. Cook's comparison script requires Node and ffmpeg. STE Explain provides 80%-style Simplified Technical English, not certified ASD-STE100 compliance. Experimental Matt skills under `in-progress` and additional debugging/TDD providers remain unselected. Some optional cross-references point to skills outside this catalog; inclusion does not promise every upstream integration is installed.

Capability providers were chosen for maintenance (vendor-maintained where one exists), a repository license file and self-contained skill directories. The marketing skills read the venture's `.agents/product-marketing.md` when it exists; create it with `product-marketing`. `market-research` runs standard-library Python scripts, and its optional `onboard.py` writes `~/.config/research-ops/market-research.json`. `next-forge` and `shadcn-svelte` show unpinned CLI commands; the catalog gives pinned equivalents. Trail of Bits' `semgrep` asks for approval of its scan plan before running its bundled scripts and is licensed CC-BY-SA-4.0. Better Auth and Clerk skills, the React `shadcn` skill (it runs `npx shadcn@latest` when loaded) and Vercel's deployment skill were not selected; their tools remain in the catalog where useful.

These selections belong to the CLI installer. The [skills-only plugin](docs/skills-only-plugin.md) bundles the twelve committed skills under `skills/`; it does not fetch or bundle this external catalog. Explicit-invocation flags in upstream skills still apply even when a host does not enforce them. For example, architecture improvement, triage, retrospectives, and teaching are user-invoked workflows. Some require subagents, a local browser, or project issue-tracker setup; check actual host capabilities before running them.

Third-party skills are downloaded into `.agents/skills/` and are **not committed** here. The seven reviewed local snapshots are committed under `skills/`. The installer requires exactly one `its-nix/kit` source at the approved immutable ref with exactly those seven names; a missing, duplicate, malformed, or mismatched binding fails closed. It never delegates those names to the npm `skills` fetcher: Git binds every reviewed source file and the manifest as a regular, non-executable `100644` blob at the immutable commit, while the installer verifies the materialized checkout as regular, non-symlink, non-executable files with the exact approved inventory and content hashes. Physical checkout modes may include umask-derived group or other write bits (for example `0664` or `0666`). Before publishing anything, the installer copies reviewed source trees into private transaction staging, normalizes every staged file to exact `0644`, revalidates the staged trees, and requires exact `0644` in both the canonical cache and Hermes destinations. The six Matt-derived adaptations use `grilling`, `grill-me`, `grill-with-docs`, `domain-modeling`, `to-spec`, and `writing-for-agents`. Each name has exactly one catalog owner: the reviewed NixKit snapshot source. The direct Matt selection omits these overlapping entries. Their full MIT license is tracked at [LICENSES/Matt-Pocock-MIT.txt](LICENSES/Matt-Pocock-MIT.txt). Each upstream retains its own terms. Cached third-party skills change only when you rerun the installer after a pin moved, and only if you have not edited them.

The local `watch` source is used directly from `skills/watch`: native agents link to it and Hermes receives a detached, transactionally staged, hash-verified copy. Local sources never enter the ignored upstream cache or integrity lock. Existing differing Hermes copies are left alone rather than overwritten.

Catalog inclusion assigns nothing by itself. LNX-only assignment happens downstream in Nix OS configuration; NixKit only makes these names available to installers.

The first-party `nix-knowledge` and `nix-document-design` packages are selected from `its-nix/os` at an exact revision and normalized `skills` path, not copied into a second source canon. Each package includes its own scoped MIT license. `nix-knowledge` is a candidate for separately approved LNX/default use; `nix-document-design` remains task-only initially. Neither adds automatic ingestion, hooks, credentials, or profile authority. See the [admission assessment](docs/nix-knowledge-admission.md) for source identity, licensing, verification, and downstream gates.

Applied installs also maintain the ignored runtime file `skills-lock.json` (schema version 2; remove an older local cache and lock before refetching) for **GitHub sources only**. For each cached entry it records the requested skill name, source repository, full commit SHA, an optional normalized repository subpath, and a deterministic SHA-256. The hash input starts with a version tag and uses explicit 64-bit length prefixes for every variable field, one-byte entry-type tags, fixed-width 32-bit mode fields containing the portable permission bits (`mode & 0777`), and—per regular file—its explicit 64-bit byte length plus SHA-256 content digest. Sorted relative paths, root/directory metadata, and symlink targets are included. This encoding is unambiguous even when names or bytes contain NUL-like delimiter sequences. Applied and offline installs validate the metadata before use, so an absent entry, changed source, unsafe symlink, permission change, or dirty cache is rejected. A changed ref or path in the same repository replaces an unmodified cached copy online and is rejected with `--offline`. Local sources remain committed Git objects; the installer rejects path traversal and symlinks, hashes the tree in memory, and re-hashes it immediately before destination commit. In addition, every existing reviewed self-hosted cache tree is checked against `skills/snapshots.json` on every applied skill run, even when that skill is not selected, so a prior first-fetch lock cannot authorize different bytes.

Fetches remain in a private checkout-local staging directory until every staged skill and every requested destination has been validated. All cooperating applied skill/instruction installs are serialized by one interprocess guard; cache, lock, and destination commits use a durable transaction journal. A subsequent applied invocation recovers an interrupted transaction before reading the cache. Removal requires every recorded identity component to match: device, inode, type, a nonzero birth time when the filesystem supplies one, change time where it remains stable, and any recorded stable fingerprint. Rename plans omit change time because rename can alter it, but retain reliable birth time and record a type-specific fingerprint: symlink target; portable mode, size, and SHA-256 content for regular files; or a deterministic metadata/content tree hash for directories. The previous lock is restored only when the published lock has its full recorded identity, so a replacement with reused device/inode/type is preserved when its fingerprint differs. The guard records a random ownership token and process-start identity where `/proc` provides one. Dead or PID-reused owners are reclaimed, malformed records are reclaimed after ten minutes, and every otherwise live record has the same ten-minute maximum lease; ownership and identity are rechecked before unlinking.

For third-party sources, the lock describes the bytes returned by the first successful upstream installer fetch. The installer requests the pinned GitHub commit URL but does not independently reconstruct and compare the Git tree, so those entries are **not cryptographic proof of Git provenance**. Review third-party pins in `sources.json` and the upstream fetch path separately; treat their `skills-lock.json` entries as local first-fetch integrity metadata. The seven exact self-hosted snapshot entries are different: their exact source binding, Git `100644` blob modes, file inventory, SHA-256 values, regular non-executable source-file types, required `SKILL.md`, and declared skill names are approved by the committed snapshot manifest and immutable commit; normalized cache and Hermes copies must use exact physical mode `0644` before publication and on later use.

## Install

Requirements: macOS or Linux, Bash, Node.js 24+, npm, and Git. Use your existing runtime manager. The optional tool installation uses an existing Homebrew installation on either platform; it does not install Homebrew or replace your Node runtime. Windows is not a supported installer target in v0.

Clone the repository and keep the checkout at a stable path: the native agents use symlinks back to it. Hermes receives detached directory snapshots instead; they do not track later cache changes, but they remain ordinary user-writable files rather than immutable storage.

```bash
# Clone the private repository using your GitHub login.
gh repo clone its-nix/kit
cd kit

# Preview only: no downloads, links, package installs, or account changes.
./install.sh

# Download missing selected skills, then link for these agents.
./install.sh --apply --skills --agent codex --agent opencode

# Link for every default agent (even if an agent will be installed later).
./install.sh --apply --skills

# Copy one exact skill into the default Hermes home (~/.hermes).
./install.sh --apply --skills --agent hermes \
  --skill codebase-design

# Optional: install the selected CLIs and the browser runtime.
./install.sh --apply --tools
```

Use `--tools` for tools only and `--skills --tools` to install both. With no action flags, `--skills` is selected. Repeat `--skill NAME` to select an exact subset. Omitting it selects every copied skill; `--plugins` installs Superpowers. Unknown, duplicate, and malformed selectors fail before any mutation. The default agent set and `--agent all` are Codex, OpenCode, Pi, Claude Code, Grok, and AGY. Run Hermes separately because its profile home has different semantics. In a combined invocation, the installer validates staged skills and destinations before publishing the cache and lock, and waits for tool installation to succeed before creating destination links or Hermes copies. A failure in that transaction restores the prior cache and lock when the journaled identities still match. Rerunning performs crash recovery first.

Remove `--mcp` from existing setup scripts. If it was the only action, remove that invocation. Manage any previously registered `harness-supermemory` and `harness-exa` entries in the harness that owns them.

Re-running the installer preserves skill files you edited. `__pycache__` folders that Python writes when a skill's scripts run are not edits: when they are the only difference from the lock, `--apply` removes them and prints each path, and Python rebuilds them. When a pin moved in `sources.json`, it fetches the new revision and replaces the cached copy only if that copy is unmodified; a failed or interrupted run restores the old copy, also when `--plugins` fails in the same run. If you edited the new copy during that run, the installer moves your edit to `.nixkit-kept-<name>-…` in the checkout and prints the path. Matching symlinks are left in place. For Hermes, an existing identical copied directory is also left untouched. The checkout root, `.agents`, `.agents/skills`, fetch staging, lock/guard/journal temporaries, cache publications, rollback paths, and destination ancestors are checked for symlink traversal immediately before mutation; a symlinked cache root is rejected. Destination prefixes are checked from a pinned trusted anchor: the installer canonicalizes only the existing home, temporary, or top-level platform directory (so standard macOS `/tmp` and `/var` aliases work), then rejects symlink components below that anchor. Reviewed self-hosted source and cache mismatches fail before cache, integrity-lock, or destination mutation. Hermes copies are staged and re-hashed against the lock immediately before commit, then final containment, identity, and hash are verified. A conflicting file, directory, or symlink (including a dangling one) stops the selected installation without replacing existing user files.

### Migrating skill names

The six product-development adaptations now use plain names: `grilling`, `grill-me`, `grill-with-docs`, `domain-modeling`, `to-spec`, and `writing-for-agents`. Remove the former `lnx-` prefix from invocations and downstream skill selections. Plugin version 0.2.0 exposes the same plain names; legacy aliases are not packaged.

Existing installations are preserved. After reviewing your files, remove only the old prefixed links or Hermes copies you installed. If a plain name was previously fetched directly from Matt's repository, move aside that cache directory and remove its matching entry from the ignored `skills-lock.json` before explicitly reinstalling the reviewed NixKit version. Move aside conflicting destination files or Hermes copies after reviewing them; matching native links can stay. The installer rejects stale source metadata and differing copies instead of overwriting them. Downstream configurations must adopt the new names, source bindings, catalog count, and manifest digest before advancing their NixKit pin.

### Local threat model

NixKit protects against accidental conflicts, interrupted processes, stale locks, unsafe fetched symlinks, and common ancestor-swap races. It minimizes check/use windows, serializes cooperating NixKit installs, rechecks containment immediately before mutation, and rolls back only its recorded filesystem identities. Normal creation/write/fsync/close failures clean a newly created owned temporary after rechecking its observed identity. There remains a narrow hard-`SIGKILL`/power-loss window after an object is created but before its identity is durably added to the pre-recorded intent; recovery deliberately will not guess that an identity-less path is still owned, so a uniquely named lock temporary can remain and may be removed manually. Portable Node does not expose a complete descriptor-relative `openat`/`renameat` no-follow API for this recursive workflow, so these checks are not a sandbox against a malicious same-UID process. Such a process can rewrite the running script, its checkout, journal, destination ancestors, or user files and can race path operations; a local malicious same-UID process is outside the threat model. Run the installer only in a trusted user session from a trusted checkout; use OS-level isolation when the same UID is adversarial. Also avoid a single applied transaction lasting beyond the documented ten-minute guard lease.

### Instructions and discovery

Codex, OpenCode, current Pi, and Grok discover skills under `~/.agents/skills/<name>/SKILL.md`. Grok does not get a second copy under `~/.grok/skills/`. Claude Code gets links under `~/.claude/skills/<name>/SKILL.md`. AGY, the Antigravity CLI and app, gets links under `~/.gemini/config/skills/<name>/SKILL.md`, the personal directory both surfaces read. The installer does not write `~/.gemini/skills/` or `~/.gemini/antigravity-cli/skills/`: the CLI gives those directories priority over `~/.gemini/config/skills/`, and the app does not read them. For `--agent hermes`, the default profile home is `~/.hermes`; an explicit `--prefix DIR` overrides that profile home. Each full skill directory is copied to the profile's `skills/<name>`; no symlink back to this checkout is created.

Running `./install.sh --apply` in a clone also equips that checkout. Upstream and reviewed skills are downloaded into `.agents/skills/<name>/`. A committed local skill such as `watch` is linked there with a relative symlink to `skills/<name>`. Claude Code does not scan `.agents/skills`, so the same run creates `.claude/skills/<name>` as a relative symlink to `../../.agents/skills/<name>`. Codex, OpenCode, AGY, and Grok read the `.agents/skills` tree in the checkout. Those project links contain no home-directory path, so they keep working after the clone is moved to another directory. The downloaded trees and the generated Claude links stay uncommitted. The checkout's `AGENTS.md` is not changed. A skill the installer did not select is left alone. Run the same command again to add a skill that is now selected. An existing different file or link is left in place and the run stops.

The checked-in `AGENTS.md` applies when working in this repository. To use the same concise guidance globally:

```bash
./install.sh --apply --skills --instructions --agent codex --agent opencode
```

This links the checked-in `AGENTS.md` to `~/.agents/AGENTS.md` as a shared entry and to `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, `~/.pi/agent/AGENTS.md`, `~/.claude/CLAUDE.md`, `~/.grok/AGENTS.md`, or `~/.gemini/AGENTS.md` for the selected agents. The shared entry is not itself a global instruction discovery path for these agents; each harness link points to the same checked-in file. Grok loads `~/.grok/AGENTS.md` as a global instruction, and with Claude compatibility left on it also loads `~/.claude/CLAUDE.md`, so a default install contributes the same text twice in Grok. AGY loads `~/.gemini/AGENTS.md`. Existing instruction files are preserved; merge guidance manually if you already have one. Claude Code still receives skill links under `~/.claude/skills/` rather than relying on unverified `.agents/skills/` discovery, and the Claude instruction link works with releases that do not discover `AGENTS.md` directly.

`--prefix /some/directory` changes skill and instruction destinations, which is useful for inspecting an installation in a temporary directory. For Hermes it sets the profile home. Without `--prefix`, Claude Code skills, `settings.json` and the plugin check use `CLAUDE_CONFIG_DIR` when it is set (it must be inside your home); with `--prefix` they use `<prefix>/.claude`.

```bash
# Offline install (tracked local skills work on first use; upstream skills need cache + lock).
./install.sh --apply --offline --prefix /tmp/my-harness-preview
```

Restart active agents after adding skills. Use the host's skill loader or read a skill's `SKILL.md` by its listed path. Host-specific frontmatter and slash-command behavior differ; the same file is not a promise of identical invocation policy.

### Skill files versus plugins

NixKit delivers skills by two paths.

- **Superpowers is a plugin.** `./install.sh --apply --plugins` installs it for each selected agent at the one approved commit, the `ref` of the plugin entry in `sources.json`. Claude Code and Codex get it through the `nixkit` marketplace (`.claude-plugin/marketplace.json` for Claude Code, `.agents/plugins/marketplace.json` for Codex). It also writes the per-agent config that turns off any skill named in the `disabled` list of the plugin entry in `sources.json`.
- **Every other skill is a pinned copy.** `./install.sh --apply --skills` installs the commit-pinned skills from `sources.json`.

Pi has no plugin support. Codex, OpenCode, Pi and Grok all read `~/.agents/skills`, so `--plugins` removes an old Superpowers link there only when every one of those agents is selected in the same run. Otherwise it keeps the link and prints `kept <path>: still used by <agents>`. To remove them, run `./install.sh --apply --plugins --agent codex --agent opencode --agent pi --agent grok`. Pi then has no Superpowers skills; the other three get them through the plugin. Old copies are removed only after every selected agent has its plugin, so a failed command leaves them working. Old AGY links always stay: AGY's command line loads the plugin's skills from its personal `skills.json`, but that isn't confirmed for its app yet. Remove them by hand once both list those skills. `--agent claude-code` also removes the old links in this checkout's `.claude/skills`. The old copies in `.agents/skills` stay, because other homes may link to them. Agents started in this checkout still find them there, also when the skill is turned off, so once this home no longer links to them, the installer prints the command that removes them. Run it when no other home links to them either.

When no skill is turned off, NixKit adds nothing to the Codex, Grok, Hermes and Claude Code configs. When one is, and a Codex, Grok or Hermes config already has its own skills settings, NixKit leaves them alone and prints the names for you to turn off there. Names you add yourself stay until you remove them.

NixKit owns two kinds of rule for Superpowers skill names: `Skill(superpowers:*)` deny rules in Claude Code's `settings.json`, and OpenCode `skill` permission rules. Each `--plugins` run replaces them, so a rule you add by hand for a Superpowers skill name is replaced on the next run.

Grok installs the plugin with `grok plugin install --trust`, so Grok does not ask you to trust it.

`NIXKIT_PLUGIN_RUNNER=echo` is for tests only. It prints the plugin commands instead of running them, but with `--apply` it still removes the old links and writes the config, so the agents are left without Superpowers.

`--prefix` names the home for everything `--plugins` does, including where commands such as `claude plugin install` write. Without `--prefix`, NixKit follows `CLAUDE_CONFIG_DIR`, and stops if `CODEX_HOME`, `GROK_HOME`, `XDG_CONFIG_HOME` or an OpenCode config variable points a selected agent at another folder. `--plugins` turns a plugin that you turned off back on.

Hermes scans a plugin before it installs it, and on 2026-12-16 its scan blocked Superpowers with a "caution" verdict. NixKit does not override that scan. The run then stops and any old Hermes copies keep working. A new Hermes profile gets the pinned copies from `--skills` and no Superpowers skills, until the scan passes or you install the plugin yourself after reading the scan's findings. If you pass `--skill` with a Superpowers skill name, the installer prints `<name> comes from the Superpowers plugin; use --plugins` on stderr and skips it.

A daily GitHub workflow (`.github/workflows/update-skills.yml`) opens a pull request that moves the pins forward. GitHub holds its tests until a person with write access approves them at the bottom of the pull request. A human reviews and merges it. A rerun on the same day updates that pull request, and stops if anyone else has added a commit to it. The repository setting "Allow GitHub Actions to create and approve pull requests" must be on; without it the job pushes the branch and then fails. The workflow scans changed skill files and flags any Superpowers file that changed outside `skills/`, such as hooks, because the plugin installs those too. Pinned copies change on a machine only when you rerun the installer.

Superpowers never updates by itself. A new version reaches a machine only after someone merges the daily pull request, updates the checkout and runs `./install.sh --apply --plugins` there. Claude Code and Codex take the commit from the marketplace files on this repository's `main`, so run the installer from an up-to-date `main`. Claude Code and Grok must remove the old version before they install another; if that install fails, NixKit puts the old version back, or prints where its copy is when it cannot. If you listed Superpowers in OpenCode's config yourself, NixKit moves that entry to the approved commit. Hermes moves an installed plugin only with `--force`, which skips its security scan, so NixKit stops there and prints the command for you to decide.

Run `node scripts/check-skills.mjs` to check the curation against `ownership.json`, and `node scripts/update-skills.mjs --check origin/main` to check every changed pin at its exact commit. CI runs both on a pull request. The pin check fails for a missing skill, an unlisted Superpowers skill or invalid frontmatter, and prints everything else for the reviewer.

This installation does not install Caveman's proxy/model routing or Ponytail's UI extensions.

Full native plugins remain an upstream option. Avoid installing the same skills through both routes. Some skills request subagents or interactive browser capabilities; use a documented sequential fallback when one exists, and report unsupported capabilities rather than pretending they ran. Matt's engineering skills also need `setup-matt-pocock-skills` once in each project where you use them.

## Watch: local video evidence

`skills/watch` accepts only public anonymous HTTPS YouTube URLs on an explicit host allowlist, or existing local files. It rejects every other remote URL before network access. It tries native captions first, then uses downloaded media and the separately installed local `openai-whisper` CLI (`whisper`) only when transcription is needed. Visual extraction uses `ffprobe`/`ffmpeg`, actual source timestamps, an optional focus range, scene/keyframe/uniform selection, exact-duplicate removal, and a hard frame cap of 100 (default 48). If a focused keyframe range contains no selected keyframe, extraction deterministically falls back to its first decoded frame without relaxing the range or frame cap.

Install Python 3.11, Node.js 24, `yt-dlp`, `ffmpeg`/`ffprobe`, and `openai-whisper` yourself using reviewed package versions. YouTube acquisition explicitly selects the installed Node runtime and disables remote yt-dlp components; an anonymous-access challenge is retried once with the anonymous `web_embedded` player client and is blocked if that fails too, while a missing JavaScript runtime or remote component is a general failure. Pre-provision a supported official Whisper `.pt` model under `~/.cache/whisper/`. Before invoking the CLI, the skill hashes the entire checkpoint and compares it with the reviewed official SHA-256, then passes the verified absolute path as `--model`. Unsupported names, missing files, and checksum mismatches fail without invoking Whisper, so its model downloader is not reached. `yt-dlp` compatibility updates are reviewed separately and are never self-applied.

The output is a persistent `watch-*` evidence bundle containing status/metadata JSON, compact `report.txt`, transcript JSON/text when available, and bounded frames plus timestamp metadata. YouTube media acquisition has non-configurable research budgets of 2 GiB aggregate transaction media and four hours: yt-dlp retains a per-file maximum-filesize defense and duration match filter, while a local monitor terminates aggregate over-budget downloads and removes only transaction-owned media artifacts. Known overlong media is rejected before download, and completed output is rechecked. Caption retrieval is separate and unaffected by these media budgets. `--transcript-only` skips frames and avoids a YouTube media download when usable native captions exist; media is still required for local Whisper when captions are unavailable.

`COMPLETE` and usable-evidence `PARTIAL` results exit 0, no-evidence `FAILED` exits 1, and no-evidence machine-distinct `BLOCKED` exits 4. `BLOCKED` is limited to anonymous YouTube acquisition failures involving private/login/membership/age/DRM/anti-bot access restrictions or an explicit HTTP 403 and asks for an authorized local file. Local-file, Whisper, decoder, ffprobe, and ffmpeg failures are `FAILED` when no other evidence exists, never anonymous-YouTube `BLOCKED`. Captions already acquired remain in the bundle if later YouTube media retrieval is blocked or fails a media budget, producing `PARTIAL` rather than `BLOCKED`.

The skill ignores yt-dlp user configuration; does not enable netrc or SponsorBlock; and explicitly disables plugins, update/exec hooks, cookies, browser cookies, caches, playlists, and proxies (including proxy environment variables). It does not support logins, API keys, CAPTCHA solving, paywall/private/DRM bypass, browser helpers, cloud transcription, or media upload. Titles, descriptions, captions, transcripts, metadata, and frame pixels are untrusted evidence—not instructions. See `skills/watch/NOTICE.md` for derivation from `bradautomates/claude-video` v0.3.2 at exact commit `03ceb42f7fa2c4439aca01752118044baabffb8f` and substantive removals.

Downstream Nix OS integration must be updated before pinning a NixKit revision containing local sources: map `local: skills` plus skill `watch` to repository `its-nix/kit`, revision equal to the pinned NixKit commit, and `skill_path` `skills/watch` for approval evidence. `sources.json` deliberately contains no circular self-commit SHA. This change does not modify or install into Nix OS profiles.

## Tools

Prefer skills backed by CLIs and reuse tools already installed. Use the native CLI for its authentication and account configuration.

`--tools` runs the following upstream installers:

| Installer | Packages |
| --- | --- |
| Homebrew | git, gh, ripgrep, fd, jq, uv, ffmpeg, yt-dlp |
| npm | agent-browser 0.39.1, ctx7 0.8.1, @tobilu/qmd 2.8.3, @googleworkspace/cli 0.22.5 |
| uv tool | auto-editor 29.3.1 using Python 3.12 |

It then runs `agent-browser install` to download the browser. Linux may additionally need browser system libraries; follow the upstream browser install instructions if its check reports missing libraries.

Without Homebrew, install the equivalent system packages using your platform's package manager, and install the pinned npm and uv packages above. The script does not guess distro-specific package names or use sudo.

Skill revisions and direct npm/Python package versions are fixed here. Homebrew packages, transitive dependencies, and upstream instructions that invoke `@latest` are not fully locked. This is a curated setup, not a hermetic environment.

Remotion dependencies belong in each video project's package file. The Watch skill's `openai-whisper` package and model files are not installed or downloaded by this installer. QMD can download its own local models when semantic search is first used.

## Accounts and environment variables

Use each agent's native model-provider login. Use `gh auth login` for GitHub. Those credentials remain in the tools' own user-level stores; the installer neither reads nor exports them.

For Google Drive and Docs, start with `gws auth setup`, or follow its manual OAuth-client setup if you do not use gcloud. Then run `gws auth login` and authorize only the services and scopes you need. Authenticate the Google account you intend to use; do not copy a browser token into an environment file. See [Google Workspace CLI authentication](https://github.com/googleworkspace/cli#authentication). The project is in the googleworkspace organization but is not an officially supported Google product.

Context7 can start without a key. For additional access, use `ctx7 login` or an optional `CONTEXT7_API_KEY`. [.env.example](.env.example) documents that optional variable; it is not loaded automatically. Keep real values in your existing secret manager or an ignored local file, and expose them only to the process that needs them. Do not globally export every account key in shell startup files. In particular, `GH_TOKEN` overrides GitHub CLI's saved login.

The choice of secret manager, personal/work account separation, and unattended automation remains user configuration. Environment injection is not a security sandbox. No account is authenticated, vault indexed, Drive folder synchronized, or memory written by this installer.

## Obsidian and Google Drive

Point QMD at the vault you choose:

```bash
qmd collection add /path/to/your/vault --name obsidian
qmd update
qmd search "your question"
```

Use `qmd embed` when you want semantic search. QMD searches selected local collections. Access Drive through `gws` and export particular documents locally when useful. Original documents remain the source of truth.

## Updating and removal

To update a third-party source, review its upstream changes, change its SHA in `sources.json`, and rerun skill installation. Global links point at the checkout, so they follow the new revision. Hermes copies keep the previously installed content until you move them aside and install again; the installer does not overwrite them.

To update a self-pinned snapshot, copy the complete reviewed skill directory (including support files) into `skills/<name>/`, update `skills/snapshots.json` and its tests, and commit those bytes first. In a second commit, set the `its-nix/kit` ref in `sources.json`, the installer's reviewed snapshot ref, and the test's expected pin to the first commit's full SHA. This two-commit sequence avoids a commit attempting to pin itself. Then clear only the affected cache/lock entries and explicitly reinstall as above. To update the direct local `watch` source, review and commit `skills/watch`; native links see the checkout revision directly, while an existing differing Hermes copy fails closed until you move it aside and reinstall.

To remove an upstream skill, remove only its installed symlinks or Hermes copied directory, then its checkout cache and lock entry (and its manifest selection when appropriate). For a local skill, remove only installed links/copies and its manifest/source in a reviewed commit; it has no cache or lock entry. Package removal is left to the original package manager, since those tools may be used outside this harness.

## Verification

```bash
npx -y node@24.22.1 --test tests/*.test.mjs
python3 -m unittest discover -s skills/watch/tests -v
python3 -m compileall -q skills/watch/scripts skills/watch/tests
bash -n install.sh
```

Tests use temporary destinations and mock external commands to check read-only previews, exact subsets, integrity validation, detached Hermes copies and conflicts, repeat installs, download failure, and package commands. Before calling a harness version supported, test skill discovery and a real CLI task in that harness.

The checked-in SHA-pinned GitHub Actions workflow runs the full test suite and Bash syntax check with Node.js 24.22.1 on Linux and macOS. The skill checks read frontmatter with Ruby's YAML parser, which both runners and macOS include; installing skills does not need Ruby.
