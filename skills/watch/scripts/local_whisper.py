"""Adapter for pre-provisioned official openai-whisper checkpoints."""
from __future__ import annotations
import hashlib, json, stat
from pathlib import Path
from runtime import run


# Reviewed from openai-whisper's official model URL map.  The CLI receives the
# verified absolute file path so load_model takes its local-file branch and
# cannot invoke the downloader for these requests.
MODEL_CHECKPOINTS = {
    "base": ("base.pt", "ed3a0b6b1c0edf879ad9b11b1af5a0e6ab5db9205f891f668f8b0e6c6326e34e"),
    "base.en": ("base.en.pt", "25a8566e1d0c1e2231d1c762132cd20e0f96a85d16145c3a00adf5d1ac670ead"),
    "large": ("large-v3.pt", "e5b1a55b89c1367dacf97e3e19bfd829a01529dbfdeefa8caeb59b3f1b81dadb"),
    "large-v3": ("large-v3.pt", "e5b1a55b89c1367dacf97e3e19bfd829a01529dbfdeefa8caeb59b3f1b81dadb"),
    "large-v1": ("large-v1.pt", "e4b87e7e0bf463eb8e6956e646f1e277e901512310def2c24bf0e11bd3c28e9a"),
    "large-v2": ("large-v2.pt", "81f7c96c852ee8fc832187b0132e569d6c3065a3252ed18e56effd0b6a73e524"),
    "large-v3-turbo": ("large-v3-turbo.pt", "aff26ae408abcba5fbf8813c21e62b0941638c5f6eebfb145be0c9839262a19a"),
    "turbo": ("large-v3-turbo.pt", "aff26ae408abcba5fbf8813c21e62b0941638c5f6eebfb145be0c9839262a19a"),
    "medium": ("medium.pt", "345ae4da62f9b3d59415adc60127b97c714f32e89e936602e85993674d08dcb1"),
    "medium.en": ("medium.en.pt", "d7440d1dc186f76616474e0ff0b3b6b879abc9d1a4926b7adfa41db2d497ab4f"),
    "small": ("small.pt", "9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794"),
    "small.en": ("small.en.pt", "f953ad0fd29cacd07d5a9eda5624af0f6bcf2258be67c92b79389873d91e0872"),
    "tiny": ("tiny.pt", "65147644a518d12f04e32d6f3b26facc3f8dd46e5390956a9424a650c0ce22b9"),
    "tiny.en": ("tiny.en.pt", "d3dd57d32accea0b295c96e26691aa14d8822fac7d9d27d5dc00b4ca2826dd03"),
}


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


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
    checkpoint = MODEL_CHECKPOINTS.get(model)
    if checkpoint is None:
        raise ValueError(f"unsupported local Whisper model: {model}")
    filename, expected_sha256 = checkpoint
    home = Path.home()
    model_dir = home / ".cache" / "whisper"
    model_file = model_dir / filename
    if not model_file.is_absolute():
        raise RuntimeError(f"local Whisper model path is invalid: {model_file}: path is not absolute")

    # Inspect the lexical path one component at a time.  Calling lstat() only on
    # home or its descendants would still follow a symlink in an earlier
    # component (for example, /tmp/home-alias/user when home-alias -> /home).
    directory = Path(model_file.anchor)
    directories = [directory]
    for component in model_file.parent.parts[1:]:
        directory /= component
        directories.append(directory)
    for directory in directories:
        try:
            directory_mode = directory.lstat().st_mode
        except FileNotFoundError:
            raise RuntimeError(
                f"local Whisper model is not cached: {model_file}; "
                "provision it separately before running watch"
            ) from None
        except OSError as error:
            raise RuntimeError(f"local Whisper model path is invalid: {model_file}: {error}") from error
        if stat.S_ISLNK(directory_mode) or not stat.S_ISDIR(directory_mode):
            raise RuntimeError(
                f"local Whisper cache component must be a non-symlink directory: {directory}"
            )
    try:
        model_mode = model_file.lstat().st_mode
    except FileNotFoundError:
        raise RuntimeError(
            f"local Whisper model is not cached: {model_file}; "
            "provision it separately before running watch"
        ) from None
    except OSError as error:
        raise RuntimeError(f"local Whisper model path is invalid: {model_file}: {error}") from error
    if not stat.S_ISREG(model_mode):
        raise RuntimeError(f"local Whisper model must be a non-symlink regular file: {model_file}")
    try:
        verified_dir = model_dir.resolve(strict=True)
        verified_model = model_file.resolve(strict=True)
    except OSError as error:
        raise RuntimeError(f"local Whisper model path is invalid: {model_file}: {error}") from error
    if verified_model.parent != verified_dir:
        raise RuntimeError(f"local Whisper model escapes its cache directory: {model_file}")
    observed_sha256 = file_sha256(verified_model)
    if observed_sha256 != expected_sha256:
        raise RuntimeError(
            f"local Whisper model checksum mismatch: {model_file}; "
            "replace it with the reviewed official checkpoint"
        )
    out = run_dir / "whisper"; out.mkdir(exist_ok=True)
    cmd = ["whisper", str(media), "--model", str(verified_model),
           "--device", "cpu", "--fp16", "False", "--output_dir", str(out),
           "--output_format", "json", "--verbose", "False"]
    if language:
        cmd += ["--language", language]
    result = run(cmd, timeout=7200)
    if result.returncode:
        raise RuntimeError(f"local openai-whisper CLI failed: {result.stderr.strip()[-1000:]}")
    path = out / f"{media.stem}.json"
    if not path.is_file():
        raise RuntimeError(f"local openai-whisper CLI did not produce JSON output: {path}")
    return normalize(json.loads(path.read_text(encoding="utf-8")))
