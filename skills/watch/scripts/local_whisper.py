"""Adapter for the local openai-whisper CLI; never a network API."""
from __future__ import annotations
import json, re
from pathlib import Path
from runtime import run


def normalize(payload: dict) -> list[dict]:
    segments = payload.get("segments")
    if not isinstance(segments, list):
        raise ValueError("Whisper JSON has no segments array")
    cues = []
    for item in segments:
        if not isinstance(item, dict):
            continue
        try:
            start, end, text = float(item["start"]), float(item["end"]), str(item["text"]).strip()
        except (KeyError, TypeError, ValueError):
            continue
        if start >= 0 and end >= start and text:
            cues.append({"start": round(start, 3), "end": round(end, 3), "text": text})
    return cues


def transcribe(media: Path, run_dir: Path, *, model: str = "base", language: str | None = None) -> list[dict]:
    if not re.fullmatch(r"[A-Za-z0-9._-]+", model):
        raise ValueError("invalid local Whisper model name")
    model_dir = Path.home() / ".cache" / "whisper"
    model_file = model_dir / f"{model}.pt"
    if not model_file.is_file():
        raise RuntimeError(f"local Whisper model is not cached: {model_file}; provision it separately before running watch")
    out = run_dir / "whisper"; out.mkdir(exist_ok=True)
    cmd = ["whisper", str(media), "--model", model, "--model_dir", str(model_dir),
           "--device", "cpu", "--fp16", "False", "--output_dir", str(out),
           "--output_format", "json", "--verbose", "False"]
    if language:
        cmd += ["--language", language]
    result = run(cmd, timeout=7200)
    if result.returncode:
        raise RuntimeError(f"local openai-whisper CLI failed: {result.stderr.strip()[-1000:]}")
    path = out / f"{media.stem}.json"
    return normalize(json.loads(path.read_text(encoding="utf-8")))
