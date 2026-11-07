---
name: writing-for-agents
description: Use when writing documents primarily consumed by agents.
version: 1.0.0-lnx.1
author: Matt Pocock; Hermes adaptation by LNX
license: MIT
metadata:
  source: https://github.com/mattpocock/skills/tree/5beb35b040e3de97e54fa9e386d7e42d15c295c2/skills/productivity/writing-for-agents
  upstream_commit: 5beb35b040e3de97e54fa9e386d7e42d15c295c2
  hermes:
    tags: [agent-docs, skills, prompting, context-engineering]
---

# Writing for Agents

## When to Use

Use this skill when creating or editing a skill, `AGENTS.md`, `CLAUDE.md`, or another document whose primary reader is an agent.

Write agent-facing documents so the agent follows the same reliable process each run. Preserve Matt Pocock's core model while using Hermes-native skill conventions.

## Context pointers

A context pointer names out-of-context material and states when to load it. A skill description is a pointer; so is a line in `AGENTS.md` naming another document.

- Front-load the trigger.
- Use one trigger per distinct behavioral branch; collapse synonyms.
- Keep always-loaded pointers compact.
- If must-have material is missed, sharpen its pointer before inlining the whole body.

## Two budgets

- **Context load:** tokens and attention spent every turn by always-loaded material.
- **Cognitive load:** documents the human must remember and invoke.

Spend context load only for automatic behavior. Use explicit/user-invoked skills for workflows that require human judgment.

## Information hierarchy

Place material at the highest useful tier, not the highest possible tier:

1. In-file ordered steps.
2. In-file reference used by those steps.
3. Disclosed reference behind a precise pointer.

Inline what every execution branch needs. Move branch-specific or lengthy reference under `references/`. Keep each concept's definition, rules, and caveats together.

## Completion criteria

Every step needs a checkable completion criterion. Make it both clear and demanding enough to prevent premature completion. Prefer exhaustive criteria such as “every modified interface mapped to a verification command” over vague outputs such as “review the changes.”

## Leading words

Use compact concepts already meaningful to the model—such as *frontier*, *red*, *tracer bullet*, and *ledger*—to anchor behavior. Repeat the term, not its full definition. Prefer positive target behavior; use prohibitions only for hard guardrails and pair them with what to do instead.

## Pruning

- Keep one source of truth for each meaning.
- Treat the environment as authoritative for facts agents can cheaply inspect.
- Remove stale exposition, duplicated instructions, no-ops, and sediment.
- Split by real execution branch or sequence, not merely because a file is long.
- Test whether an instruction changes behavior relative to the model's default.

## Skills

When writing or changing a skill, read [references/SKILL-MECHANICS.md](references/SKILL-MECHANICS.md). Use Hermes frontmatter and put support files only under `references/`, `templates/`, `scripts/`, or `assets/`. Use `skill_manage` for creation and edits.

## Verification

Before finishing an agent document:

1. Confirm each trigger reaches the intended material.
2. Confirm each step has a checkable end state.
3. Confirm branch-specific reference is disclosed rather than buried in the main sequence.
4. Confirm repeated meanings have one authority.
5. Load the resulting skill with the host's skill loader, or read its installed `SKILL.md`, and verify all linked files resolve.
