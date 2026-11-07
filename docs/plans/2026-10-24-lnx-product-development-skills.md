# LNX product-development skill snapshots

This is the original snapshot admission plan. The namespace decision below is superseded: the six adaptations now use plain names, and the direct Matt selection omits overlapping names. See [migration guidance](../../README.md#migrating-skill-names) and `skills/snapshots.json` for the current inventory.

## Design

NixKit vendors seven reviewed LNX product-development skill directories under `skills/<name>/`. Six Matt Pocock-derived adaptations are deliberately published under `lnx-*` names, while the Nix-authored `nix-idea-to-mvp` keeps its existing name. Namespacing lets the unchanged upstream Matt payloads remain available to existing consumers and Leads.

These are adapted snapshots, not a new installer path: the existing pinned GitHub fetch downloads them from `its-nix/kit` into the normal cache and applies the existing lock, staging, validation, and destination transaction rules. Catalog inclusion alone assigns no skill to LNX or any other Lead; LNX-only assignment is downstream Nix OS configuration.

The snapshot inventory and per-file SHA-256 values live in `skills/snapshots.json`. The complete Matt Pocock MIT text is tracked at `LICENSES/Matt-Pocock-MIT.txt`; each adapted snapshot's `references/UPSTREAM.md` records its original path, immutable upstream commit, license, and local namespacing adaptation.

Self-pinning requires two commits:

1. Add the complete namespaced snapshot trees, inventory, license, design, and tests without changing `sources.json`.
2. Add one `its-nix/kit` source at commit 1's full SHA (`da5f36fc4c470fa28ffdcab1a6c6aaa3750bded3`), selecting exactly the seven local names, then add the pin-dependent documentation and tests.

## Acceptance

- Exactly these snapshots are present: `lnx-grilling`, `lnx-grill-me`, `lnx-domain-modeling`, `lnx-grill-with-docs`, `lnx-to-spec`, `lnx-writing-for-agents`, and `nix-idea-to-mvp`.
- Every snapshot file, including references, is inventoried and hashed.
- Adapted dependencies use only their `lnx-*` names.
- The existing 41-skill source catalog, including all nine names and the pin in the Matt Pocock record, remains semantically unchanged.
- Commit 2 adds seven globally unique names for 48 skills total and pins `its-nix/kit` to commit 1, never commit 2.
- No installer, security behavior, private data, or Lead assignment changes.
- Node 24 tests, Bash syntax, and `git diff --check` pass.
