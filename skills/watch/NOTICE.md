# Notice

This skill derives selected local acquisition, timestamp, frame-budget, and frame-deduplication ideas from `bradautomates/claude-video` v0.3.2, exact commit `03ceb42f7fa2c4439aca01752118044baabffb8f`, Copyright (c) 2026 Bradley Bonanno, under the MIT License in `LICENSE`.

NixKit rewrote and narrowed those parts for Python 3.11 standard-library operation. It removed Gemini, Groq, cloud/OpenAI media APIs, WhisperX, hooks, setup/update/install code, configuration and credential loading, cookie/browser authentication, proxy workarounds, non-YouTube extractors, and every login/CAPTCHA/DRM/private-content bypass. Transcription is only through the separately installed local `openai-whisper` command-line executable named `whisper`. No model or dependency is downloaded by this skill.
