---
name: nix-idea-to-mvp
description: Use when turning a Nix idea into a verified MVP.
version: 1.0.0
author: LNX
license: MIT
metadata:
  hermes:
    tags: [nix, product-development, spec-driven-development, mvp]
    related_skills: [lnx-grilling, lnx-grill-me, lnx-grill-with-docs, lnx-domain-modeling, lnx-to-spec, lnx-writing-for-agents, writing-plans, subagent-driven-development, verification-before-completion]
---

# Nix Idea to MVP

## When to Use

Use for a non-trivial Nix product, PRD, feature, or architectural idea that needs discovery, specification, implementation, and end-to-end verification. Skip it for tiny, explicit, reversible tasks.

Combine Matt Pocock's intent-refinement skills with the existing Superpowers/Hermes execution pipeline. Use this workflow for non-trivial product, feature, PRD, or architecture work. Do not impose it on tiny, explicit, reversible tasks.

## 1. Ground first

Inspect the repository, project documents, current behavior, and relevant code before asking questions. Retrieve facts yourself; reserve questions for decisions only.

## 2. Resolve the design tree

- For a general plan, product vision, or decision, load `lnx-grill-me` and its `lnx-grilling` dependency.
- For engineering work whose vocabulary, boundaries, invariants, or architectural decisions matter, load `lnx-grill-with-docs`, `lnx-grilling`, and `lnx-domain-modeling`.

Work the frontier in rounds. Recommend answers. Probe failure states, lifecycle boundaries, permissions, degraded modes, migration, observability, reversibility, and explicit non-goals where relevant.

Do not implement while branches remain silently assumed. Finish this phase only when the frontier is empty and the user confirms shared understanding.

## 3. Materialize the spec

Load `lnx-to-spec`. Create a durable local spec using the resolved conversation, repository evidence, glossary, and ADRs. External publication to GitHub, Linear, or another tracker requires user request or approval.

The spec is the authority. It must state the problem, user-visible solution, exhaustive user stories, implementation decisions, testing decisions, out-of-scope items, and unresolved risks. Ask the user to approve it before implementation.

## 4. Plan the implementation

After spec approval, load `writing-plans`. Produce bite-sized tasks with exact interfaces, test seams, verification commands, dependencies, and acceptance criteria. Ensure every spec requirement maps to a task and a check.

## 5. Execute at speed

For independent or mostly independent tasks, load `subagent-driven-development`: fresh implementer per task, spec-and-quality review per task, then a whole-branch review. Use existing project execution conventions and an isolated worktree where applicable.

For tightly coupled or very small plans, execute natively but retain TDD, verification, and final independent review appropriate to risk.

Do not stop between reversible implementation tasks. Stop only for consequential external actions, destructive/irreversible choices, security-sensitive operations, or a broken spec that leaves every path as a guess.

## 6. Verify the MVP

Load `verification-before-completion`. Exercise the real consumer path, not only mocks. Report exact test/build/runtime evidence and disclose any remaining gaps. An MVP is complete only when its acceptance criteria work end to end.

## Fast-path rule

If the request is explicit, small, reversible, and has no meaningful product branch, skip grilling and act. Rigor should remove rework, not create ceremony.
