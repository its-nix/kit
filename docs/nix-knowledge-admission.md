# Nix knowledge catalog admission

The catalog selects only `nix-knowledge` and `nix-document-design` from the original public OS source at `1182c51c33ccb8a6c3b095bf551864fc5cb061c6`, under normalized path `skills`. This is availability, not assignment or activation. No live profile, approval, hook, credential, or remote state is changed by this NixKit patch.

## Provenance and license

- NixKit base: `f5377ca3219daf4f33f6e8525f9438318dabcd2f`.
- Original source: `https://github.com/its-nix/os`, public visibility verified via GitHub metadata.
- Exact source revision fetched from origin: `1182c51c33ccb8a6c3b095bf551864fc5cb061c6`.
- Knowledge subtree Git ID: `f65a70a6e0be36213c5f5f08e3ad314d623d6136`.
- Document-design subtree Git ID: `ace63ecce3d478451e965fd7bbbaedfda8ca3b5e`.
- `sources.json` SHA-256: `a23b87ae26784ac9571da5e7047f054d01ab3435b295c77b6c289bf5e4a3ec49`.
- Unchanged `install.mjs` SHA-256: `9748b8338c88c766208fa54fa144c95f0cd282a72f95327f485641ce85c18041`.

The previously proposed source `262d4a08297bd5efb2790c7aa6a996d4666dea12` had only `license: MIT` frontmatter, no root or package license file, and lifecycle-specific “inert/not installed” wording. It was not admitted. The revised source has lifecycle-neutral instructions and complete **package-scoped** MIT notices, Copyright (c) 2026 Nix. No root/repository-wide MIT grant is asserted. The notices permit use, modification, distribution, sublicensing, and commercial reuse with preservation of the full notice and disclaimer; they cover only the original documentation inside each named package, not the OS repository or linked third-party content. The actual acquisition retained both complete notices byte-for-byte.

| Source file | SHA-256 |
| --- | --- |
| `skills/nix-knowledge/LICENSE` | `d73665d2fe6418657ed373c61aa5112d4a880c211090f6e4034e5d707174cf5b` |
| `skills/nix-knowledge/SKILL.md` | `ed0385a9dc4351aaa607302e4faf51c0eedcb28202fcb1b0bf162544c890e9cf` |
| `skills/nix-knowledge/references/contribution-contract.md` | `8f57fc1592cb8775f8005602c7168fb801b59bdaf592accf9832c7495be3390d` |
| `skills/nix-document-design/LICENSE` | `d1a96c656337add8c5b97bb11bbe5e959555a656a66eccbe3d15e8eb62115927` |
| `skills/nix-document-design/SKILL.md` | `1031a1a32c56026759d31c2b6fad86ecfac5b3114276264061d44dd99a1f920e` |
| `skills/nix-document-design/references/portable-markdown.md` | `a32d36d9d6d2639fcfd5ce3575108fe646ab583f843fd3b68decf64786e0f904` |

All six entries are regular non-executable Git blobs (`100644`). No source files are duplicated in NixKit. No executables, dependencies, services, plugins, automatic ingestion, updater, or lifecycle hooks are introduced.

## Capability and authority assessment

The knowledge skill requests bounded, authorized retrieval and reviewed contributions through the KB's own contract. It preserves provisional/disputed status and project ownership; native Hermes memory and sessions remain profile continuity, not shared organizational truth. The design skill supplies portable Markdown authoring guidance; its rendering requirements are future acceptance gates, not claims of tested GitHub/Obsidian rendering. Both explicitly deny self-authorized installation, publication, profile mutation, and knowledge promotion.

Their linked repositories still require independent task/access authority. Private KB reachability, note validity, knowledge correctness, viewer rendering, and fresh-session behavior are not established by acquiring skill files. These instructions are not a filesystem or credential sandbox. Initial intended governance is separately approved LNX/default knowledge use, with document design task-only, not blanket specialist assignment.

## Existing installer route and regression tests

No installer change is needed. The exact `{repo,ref,path,skills}` source variant already exists. `validRepositoryPath` rejects empty, absolute, traversal, backslash, and non-normalized components. `sourceLabel`, the pinned GitHub tree URL, lock metadata, and integrity comparisons preserve `path`. `fetchMissing` sends only missing selected names to `skills@1.7.2` in private staging before transactional cache, lock, and destination publication.

The new tests cover the exact two-name catalog binding, no duplicate local canon, unchanged local-only `watch` discriminator, subset-only read-only preview, exact narrowed fetch arguments, path-bound lock, detached Hermes copy, offline idempotence, and malformed path rejection before mutation. Existing path-drift integrity and transaction/security tests remain in force. A sabotage run removing the URL path suffix from a scratch copy of the installer made the new subset-fetch regression fail with the missing `/skills` URL; the original installer remained unchanged.

## Executed acquisition and host security evidence

A separate scratch-only copy of NixKit ran the real installer with Node `24.22.1`:

```bash
node install.mjs --apply --skills --agent hermes \
  --prefix "$SCRATCH/kit-nix-real-profile" \
  --skill nix-knowledge --skill nix-document-design
```

The real subprocess invoked:

```bash
npx --yes skills@1.7.2 add \
  https://github.com/its-nix/os/tree/1182c51c33ccb8a6c3b095bf551864fc5cb061c6/skills \
  --skill nix-knowledge nix-document-design --agent codex --yes --copy
```

It cloned that exact GitHub revision, reported “Found 2 skills,” and installed exactly those two packages. Independent comparison against `git ls-tree`/`git cat-file` from a separately fetched origin revision proved the full six-file inventory, original bytes, regular file types, and non-executable modes in both cache and scratch Hermes destination. Both package notices survived. No approval or profile configuration was created. Repeating the installer with `--offline` succeeded without another fetch.

The generated path-bound version-2 integrity lock recorded these NixKit directory-hash-v2 values (including actual directory/file modes, `0775`/`0664` under this host's umask; files remained non-executable):

| Package | Acquired tree SHA-256 |
| --- | --- |
| `nix-knowledge` | `0af665ca5d47c53dccab5ebf88d28f03149f0c15551e30f0468f46162fa82c4a` |
| `nix-document-design` | `4f6dba412051ccb2ed43ec1cbe11ebfec5e799ecaa38d4ca2bea98c77a4b0c53` |

This run independently compared bytes to Git; the general installer still supplies only first-fetch integrity metadata for ordinary GitHub sources, not independent Git-provenance enforcement on every future fetch.

Hermes installation `9c361506de2d642874c0b8e00bf34a2da0f676a3` was clean. Its actual `tools.skills_guard.scan_skill` and `should_allow_install` functions (`skills-guard-v10`, source `its-nix/os`, **community** trust) scanned both cache and destination trees: both verdicts **safe**, both policy results allowed, no bypass or trust elevation. Findings were informational `agent_config_ref` references to `AGENTS.md`: two for knowledge and one for design. No dangerous verdict was ignored. This is a static package scan, not proof that all future agent behavior is safe or that the governed OS wrapper automatically performs that scan.

## Repository verification

- `npx -y node@24.22.1 --test tests/*.test.mjs`: 96 tests passed (92 base tests plus four new tests).
- `python3 -m unittest discover -s skills/watch/tests -v`: 62 tests passed.
- `git diff --check`: passed.
- Original `/home/liornisimov/Projects/kit` working tree remained clean; work is isolated on a feature worktree. The scratch acquisition had no remaining fetch stage, guard, or transaction journal, and neither candidate exists at the live default-profile root skill destination.

## Downstream gates and rollback

Before dependent publication or activation, independently review and publish this exact NixKit commit and verify its remote reachability. Downstream OS must advance its NixKit commit, source-manifest digest, complete 59-name classification, verifier expectations, and tests. The installer digest remains unchanged; no widening of the local `watch` discriminator is necessary. Bind future source evidence to `its-nix/os`, revision `1182c51c33ccb8a6c3b095bf551864fc5cb061c6`, paths `skills/nix-knowledge` and `skills/nix-document-design`, and their same-revision package license files.

Any persistent assignment needs an immutable proposal and genuine separately authenticated approval; this catalog patch creates no receipt. Keep document design task-only initially. A later authorized rollout must preview the full effective LNX/default set against the real destination, preserve host-native skills, scan exact candidates without bypass, verify acquisition, and run a fresh-session behavior test. No live rollout or fresh-session test was performed here. OS PR45 and KB PR1 remain independent review/merge gates; catalog acquisition does not merge or approve either, or promote provisional KB facts.

Rollback before activation: revert this NixKit catalog/docs/tests commit. Scratch acquisition can be discarded by removing only its dedicated scratch checkout and scratch destination. No live artifacts exist to uninstall. If a future rollout occurs, rollback must follow its separately approved profile-scoped procedure, preserving any concurrent user replacement rather than deleting paths blindly.
