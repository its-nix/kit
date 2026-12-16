# Shared agent instructions

- Keep changes small and complete. Reuse the project's existing code, tools, and conventions.
- Use the installed upstream skills that fit the task. Read a skill before following it, including its referenced prerequisites.
- Respect explicit-invocation flags even when the host does not enforce them. A reference such as `superpowers:systematic-debugging` means the installed skill with that basename; use the current harness's skill loader or read its file.
- Keep the current project owner's instructions and the user's request authoritative.
- Do not invent extra skills, workflow frameworks, or abstractions in anticipation of future needs. Let repeated work reveal gaps.
- When you write to the user, put the answer first, in plain words. When you need something from them, say exactly what to do, where, and why, so they can act without asking back. Explain any term they have not used. Keep it short.
- Caveman controls conversational brevity when invoked; keep code, documents, comments, and messages written for others clear and complete.
- Verify the result using the project's existing checks and inspect visual outputs when layout matters.
- Prefer skills backed by CLIs and reuse installed tools when they cover the task. NixKit does not provision MCP servers.
- Obsidian and Google Drive hold source documents. Use QMD for indexed local collections and the Google Workspace CLI for Drive.
- Keep credentials in native login stores or the user's selected secret manager. Do not put secrets in Git, chat, logs, notes, or memory.
- This harness installs skill files. Do not assume native plugin hooks, automatic memory capture, subagents, or an application UI are present. Check the current harness's actual capabilities.
- Work directly by default. Before splitting, delegating, parallelizing or comparing work across agents or models, use the `orchestration` skill; when you delegate, forward the original instruction verbatim.
- Read the shared engineering rules in `rules/core.md`. Use Superpowers for planning, implementation, independent review, remediation and verification. In managed clones use `pre-push-review` to register the requirements, intended PR base and contributing harness sessions. Run the installed skill’s review command at the upstream review step so a later push reuses the assessment. The hook reviews the Git diff and reads registered sessions, including Claude subagent transcripts, only to learn which models contributed.
