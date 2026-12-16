# NixKit skills-only plugin

NixKit can be installed as a portable, **skills-only** plugin for ChatGPT and Codex. The repository root is the plugin root: `.codex-plugin/plugin.json` is its manifest, `skills/` contains the actual workflows, and `.agents/plugins/marketplace.json` exposes the plugin without copying skills into a second tree.

The plugin includes **no MCP server configuration, registered apps, hooks, or runtime service**. It needs no separate backend. The existing optional NixKit installer/tool integrations are independent of this plugin and are not run by plugin installation.

## Contents and limitations

- The plugin packages the twelve committed skills under `skills/`: seven reviewed product-development workflows, `watch`, `self-review`, `pre-push-review`, `orchestration` and `capabilities`, including their committed references and scripts.
- The other skills in `sources.json` come from NixKit's separate CLI installer: `--skills` fetches the pinned copies and `--plugins` installs Superpowers as its own plugin. **They are not bundled in this plugin**. This includes the product/technical spec writers and `iterate-until-verified`. For example, the `nix-idea-to-mvp` skill refers to `writing-plans`, `subagent-driven-development`, and `verification-before-completion`. Those steps need independently installed skills or the corresponding manual workflow.
- Elephant-Goldfish Model is a separate, full upstream plugin. Its reviewer personas, shared standards, and harness docs live outside individual skill directories. Neither this skills-only plugin nor the CLI skill fetcher installs EGM; see the [specification and verification guide](specification-and-verification.md).
- Version 0.2.0 exposes `grilling`, `grill-me`, `grill-with-docs`, `domain-modeling`, `to-spec`, and `writing-for-agents` without the former `lnx-` prefix. Bundled dependencies use the host's skill loader or their installed `SKILL.md` files. Update saved invocations to the plain names; no legacy aliases are packaged.
- Version 0.3.0 adds `capabilities`, the catalog of reusable venture capabilities. Its query script needs Node; the skills and tools it names are installed separately.
- Executable skill scripts may require a supported local runtime; their presence does not grant ChatGPT a shell or change host permissions.

## Codex

Add the public NixKit marketplace:

```bash
codex plugin marketplace add its-nix/kit
```

Then select/install **NixKit** from the plugin directory in a supported Codex client. Refresh it when needed:

```bash
codex plugin marketplace upgrade nixkit
```

This marketplace entry points to `./` (the repository root), so it packages the committed `skills/` tree without duplication.

The same marketplace also lists `superpowers`, sourced from `https://github.com/obra/superpowers.git`. Claude Code reads the matching entry in `.claude-plugin/marketplace.json` (`nixkit` from `./` and `superpowers` from the `obra/superpowers` GitHub repository). `./install.sh --apply --plugins` adds the marketplace and installs Superpowers for you.

## ChatGPT workspace GitHub sync

If your ChatGPT workspace supports GitHub marketplace import, a workspace administrator can go to **Admin Console → Plugins → Add → Import marketplace**, enter `https://github.com/its-nix/kit`, leave **Path** empty, and select branch `main`. Authorize access to this private repository. Install/enable **NixKit** in the workspace.

Imported GitHub marketplaces are checked for updates daily, with a manual **Sync now** option. The repository manifests alone **do not** install the plugin into an account or enable sync: supported workspace access and one-time import/authorization are still required. Review changes before merging to `main`, since future syncs pull from that branch.

## Maintenance

GitHub `main` remains the source of truth. Edit the canonical files under `skills/`; do not maintain duplicated ChatGPT/Codex copies. Version `.codex-plugin/plugin.json` deliberately for packaged releases, and check that every published skill has a valid `SKILL.md`. 
