# Local-Only Watch Skill Implementation Plan

> **For Hermes:** Use subagent-driven-development to implement this plan task-by-task.

**Goal:** Add a version-controlled, reproducible first-party `watch` skill to NixKit for public YouTube URLs and local video files.

**Architecture:** Track the skill under `skills/watch/` and extend NixKit's source manifest/installer with a strict local-source variant. Native agents link directly to the committed tree; Hermes receives the existing transactionally staged, deterministic-hash-verified detached copy. Local sources do not enter the ignored upstream cache or schema-v2 GitHub integrity lock. Adapt the proven local acquisition, transcript, and bounded-frame design from `bradautomates/claude-video` v0.3.2 at commit `03ceb42f7fa2c4439aca01752118044baabffb8f`, retaining MIT attribution while removing every cloud, credential, cookie, login, proxy, auto-update, and auto-install path.

**Tech Stack:** Python 3.11 standard library, `yt-dlp`, `ffmpeg`, `ffprobe`, local `whisper` CLI, Node.js 24 installer/tests.

---

## Acceptance contract

- Inputs: anonymous public YouTube URL or existing local video file only.
- Reject all non-YouTube remote URLs before network access.
- YouTube retrieval ignores user yt-dlp configuration, does not enable netrc or SponsorBlock, and explicitly disables cookies, browser cookies, and proxies.
- Native captions are preferred. Local Whisper CLI is the only transcription fallback.
- Visual evidence is bounded by a positive frame cap and includes actual source timestamps.
- Output is a timestamped evidence bundle with metadata, coverage/status, transcript, frame paths, and errors.
- Anonymous access failures return a machine-distinct `BLOCKED` result and ask for a local file. No account, cookies, browser extraction, proxies, CAPTCHA, DRM, private-video, paywall, or anti-bot workaround exists.
- Frames, captions, titles, descriptions, and transcript text are documented and treated as untrusted evidence.
- No Gemini, Groq, OpenAI media API, API keys, config-file credential loading, automatic installer, or self-update code exists.
- Skill source, tests, provenance, and license attribution are tracked in NixKit.
- NixKit preview remains read-only; local skills use direct committed source plus the same transactional destination behavior and deterministic tree hash as upstream destinations; conflicting destinations still fail closed.
- No profile installation or Nix OS assignment occurs in this PR.

### Task 1: Add first-party local skill sources to NixKit

**Files:**
- Modify: `sources.json`
- Modify: `install.mjs`
- Modify: `tests/install.test.mjs`
- Modify: `README.md`

**Steps:**
1. Add failing fixtures/tests for a strict manifest union: GitHub source `{repo,ref,skills}` or local source `{local,skills}`, with no extra/mixed keys and contained normalized local paths.
2. Prove the tests fail on the current installer.
3. Implement local-source validation, provenance display, direct native links, in-memory deterministic hashing, and transactional detached Hermes copies without changing the strict schema-v2 GitHub lock or weakening pin validation.
4. Add tests for preview read-only behavior, offline install, traversal/symlink rejection, same-install local source mutation/hash mismatch, idempotence, and detached Hermes copies.
5. Run `node --test tests/install.test.mjs`.

### Task 2: Implement the narrow `watch` evidence pipeline

**Files:**
- Create: `skills/watch/SKILL.md`
- Create: `skills/watch/LICENSE`
- Create: `skills/watch/NOTICE.md`
- Create: `skills/watch/scripts/runtime.py`
- Create: `skills/watch/scripts/download.py`
- Create: `skills/watch/scripts/transcript.py`
- Create: `skills/watch/scripts/frames.py`
- Create: `skills/watch/scripts/local_whisper.py`
- Create: `skills/watch/scripts/watch.py`
- Create tests under: `skills/watch/tests/`

**Steps:**
1. Add failing unit tests for URL allowlisting, anonymous yt-dlp arguments, caption selection, VTT parsing, Whisper JSON normalization, timestamp/range validation, frame caps/deduplication, output status, and `BLOCKED` classification.
2. Prove the targeted tests fail before implementation.
3. Adapt only the required MIT-licensed local components from the pinned upstream revision, retaining attribution and recording meaningful modifications.
4. Implement one bounded CLI: caption-first acquisition, media only when required, local Whisper fallback, bounded frame extraction, deterministic evidence files, and explicit exit statuses.
5. Ensure subprocesses use argument arrays with no shell; generated paths remain inside the per-run output directory; local source files are never deleted or overwritten.
6. Run the full Python unit suite.

### Task 3: Integrate verification and documentation

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: `README.md`
- Modify: `.gitignore` if generated Python artifacts require it

**Steps:**
1. Add a pinned Python setup action and run the stdlib unit suite on Linux and macOS without downloading models or contacting YouTube.
2. Document runtime prerequisites, local-only/privacy boundaries, outputs, failure semantics, exact provenance, and the fact that `yt-dlp` compatibility updates are separately reviewed.
3. Scan tracked files for cloud endpoints/providers, credential loaders, cookie/browser flags, proxy workarounds, unsafe subprocess use, and generated artifacts.
4. Run Python compilation, Python unit tests, Node installer tests, Bash syntax, JSON parsing, and `git diff --check`.
5. Run one live public-YouTube caption-first smoke test plus one generated local-video frame/transcript-path test when host dependencies permit. Do not store downloaded media or test outputs in Git.

### Task 4: Independent review and publication

1. Run a fresh specification-compliance review against this document.
2. Fix every gap, then rerun spec review until PASS.
3. Run a separate code-quality/security review; fix every critical/important finding and rerun until APPROVED.
4. Commit the exact reviewed result, push `feat/watch-skill`, open a PR to `main`, read it back, and verify exact-head CI.
5. Stop before merge or profile installation; those are separately consequential and approval-gated.
