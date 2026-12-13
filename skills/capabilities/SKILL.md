---
name: capabilities
description: Use when starting or extending a Nix venture and you need to find, install or combine an existing capability (SaaS starter, auth, payments, database, email, UI, deployment, market research, SEO, landing pages, outreach, growth experiments, review, flow tests, monitoring, observability, security) instead of building it.
---

# Capabilities

NixKit's capability catalog maps each recurring business need to the mature skills, open-source tools and templates that already solve it. Check it before you write custom infrastructure, growth tooling or quality checks. It selects and composes providers; it adds no runtime or framework.

[catalog.json](catalog.json) is the single source. Each capability lists its area, the NixKit skills that carry the method, the pinned tools or templates that do the work, its inputs, outputs, prerequisites, a practical example and how it was validated. Recipes name compositions of capabilities; they are not tested as a whole, so check each capability's status.

## Find

Run the bundled script with Node 22 or newer. It reads only the catalog and never installs anything.

```bash
node <this-skill>/scripts/capability.mjs list            # every capability
node <this-skill>/scripts/capability.mjs list growth     # one area: product, growth or quality
node <this-skill>/scripts/capability.mjs search polar    # text search across all fields
node <this-skill>/scripts/capability.mjs show payments   # inputs, outputs, prerequisites, example
node <this-skill>/scripts/capability.mjs recipes         # named compositions
```

## Install

`install` prints commands; it does not run them. The first line previews the catalog skills with the NixKit installer from a NixKit checkout; add `--apply` to install them. The tools follow in capability order, so a scaffold such as `sv create` comes before the add-ons it hosts. Uncommented lines are pinned installers to run in the venture repository or machine after review; commented lines are pinned tools that need no installation (npx, Docker, bundled scripts), with how each is used.

Every tool carries its own status, and so does each capability. A capability is `verified` only when its method ran end to end on a real system or a scratch app; a verified tool inside a `pinned` capability (Lighthouse under `seo`, the sizing script under `market-research`) means the tool works but the method has not been run on a real venture yet.

```bash
node <this-skill>/scripts/capability.mjs install launch-saas
node <this-skill>/scripts/capability.mjs install payments transactional-email
```

In Nix OS profiles, persistent skills still need the profile approval in that repository's `skills/packs.json`. Use the printed skill names in the proposal.

## Compose

1. Read the venture's own product document and code first. Reuse what the venture already runs: a capability's example is a starting point, not a replacement for a working integration.
2. Pick capabilities by the outcome you need. Read each listed skill before following it.
3. Prefer one recipe. Add a capability only for a named need the recipe misses.
4. Keep each venture's credentials in its own secret store. The catalog never holds keys, and examples use placeholders.
5. Verify with the capability's validation step and the venture's own checks before claiming it works.

When no capability fits, say so, propose the mature upstream project you would add, and leave the catalog change for a reviewed NixKit pull request.
