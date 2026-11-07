# Skill Mechanics

## Invocation

- **Model-invoked:** keep a short trigger-first description so Hermes can discover the skill automatically and other skills can route to it.
- **User-invoked:** use explicit invocation when only the human should start the workflow, avoiding permanent context load.

Choose model invocation only when autonomous reach is necessary. A user-invoked skill may route by telling the agent to load model-invoked dependencies explicitly through the host's skill loader or by reading their installed `SKILL.md` files.

## Splitting

Split shared reference into a model-invoked skill when several workflows need it and its trigger is independently meaningful. Otherwise keep branch-specific detail under `references/`.

## Router skills

When the human-facing workflows become hard to remember, create one compact router skill that names the workflows and their trigger conditions. Keep the router thin; behavior remains in the routed skills.

## Hermes constraints

- Keep descriptions at 60 characters or fewer, trigger first, ending with a period.
- Put supporting content under `references/`, `templates/`, `scripts/`, or `assets/`.
- Use `skill_manage` to create and update skills.
- Verify with the host's skill loader or by reading the installed `SKILL.md`, checking linked files and readiness.
