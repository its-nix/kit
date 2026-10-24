"""Caption parsing and transcript persistence."""
from __future__ import annotations
import html, json, re
from pathlib import Path

STAMP = re.compile(r"(?P<a>\d{2}:\d{2}(?::\d{2})?[.,]\d{3})\s+-->\s+(?P<b>\d{2}:\d{2}(?::\d{2})?[.,]\d{3})")
TAG = re.compile(r"<[^>]+>")


def seconds(value: str) -> float:
    parts = value.replace(",", ".").split(":")
    return sum(float(part) * 60 ** i for i, part in enumerate(reversed(parts)))


def parse_vtt(text: str) -> list[dict]:
    cues = []
    blocks = re.split(r"\r?\n\s*\r?\n", text.lstrip("\ufeff"))
    for block in blocks:
        lines = [x.strip() for x in block.splitlines() if x.strip()]
        timing = next((i for i, line in enumerate(lines) if STAMP.search(line)), None)
        if timing is None:
            continue
        match = STAMP.search(lines[timing]); body = " ".join(lines[timing + 1:])
        body = html.unescape(TAG.sub("", body)).strip()
        if body and (not cues or body != cues[-1]["text"]):
            cues.append({"start": round(seconds(match.group("a")), 3),
                         "end": round(seconds(match.group("b")), 3), "text": body})
    return cues


def save_transcript(run_dir: Path, cues: list[dict], provenance: dict) -> None:
    payload = {"provenance": provenance, "cues": cues}
    (run_dir / "transcript.json").write_text(json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    (run_dir / "transcript.txt").write_text("\n".join(f"[{c['start']:.3f}] {c['text']}" for c in cues) + ("\n" if cues else ""), encoding="utf-8")
