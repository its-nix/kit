"""Process and deterministic JSON helpers (Python 3.11 stdlib only)."""
from __future__ import annotations
import json, os, subprocess
from pathlib import Path


def command_environment(cmd: list[str]) -> dict[str, str]:
    environment = dict(os.environ)
    if Path(cmd[0]).name == "yt-dlp":
        for key in list(environment):
            if key.lower() in {"http_proxy", "https_proxy", "all_proxy", "no_proxy"}:
                environment.pop(key)
    return environment


def run(cmd: list[str], *, timeout: int = 120) -> subprocess.CompletedProcess[str]:
    if not isinstance(cmd, list) or not cmd or not all(isinstance(x, str) for x in cmd):
        raise TypeError("command must be a nonempty string array")
    try:
        return subprocess.run(cmd, shell=False, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout,
                              env=command_environment(cmd))
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"{cmd[0]} timed out after {timeout}s") from exc
    except OSError as exc:
        raise RuntimeError(f"cannot run {cmd[0]}: {exc}") from exc


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
