"""Anonymous, configuration-isolated YouTube acquisition via yt-dlp."""
from __future__ import annotations
import json, math, re, stat
from pathlib import Path
from urllib.parse import urlsplit
from runtime import run

HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtube-nocookie.com", "youtube-nocookie.com"}
BLOCKED_PHRASES = (
    "private video",
    "sign in",
    "sign-in required",
    "log in",
    "login required",
    "authentication required",
    "authorization required",
    "requires authentication",
    "age-restricted",
    "age restricted",
    "confirm your age",
    "age verification",
    "drm protected",
    "not a bot",
    "captcha",
    "members-only",
    "members only",
    "only available to members",
    "bot challenge",
    "access challenge",
)

# Hard YouTube media acquisition budgets. Captions are fetched separately and
# are not subject to these media-only limits.
MAX_MEDIA_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB
MAX_MEDIA_DURATION_SECONDS = 4 * 60 * 60  # 4 hours


def validate_youtube_url(value: str) -> str:
    parsed = urlsplit(value)
    if parsed.scheme != "https" or parsed.hostname not in HOSTS or parsed.username or parsed.password or parsed.port is not None:
        raise ValueError("only anonymous HTTPS YouTube URLs are accepted")
    return value


def common_args() -> list[str]:
    return ["yt-dlp", "--ignore-config", "--no-update", "--no-playlist", "--no-cache-dir", "--no-cookies",
            "--no-cookies-from-browser", "--proxy", "", "--socket-timeout", "15",
            "--retries", "1", "--fragment-retries", "1", "--extractor-retries", "1", "--no-plugin-dirs",
            "--no-exec", "--no-remote-components", "--js-runtimes", "node",
            "--use-extractors", "youtube"]


def blocked(message: str) -> bool:
    lower = message.lower()
    return any(phrase in lower for phrase in BLOCKED_PHRASES) or bool(
        re.search(r"(?:http error|status(?: code)?)\s*403\b", lower)
    )


def select_caption(info: dict, language: str = "auto") -> dict | None:
    for kind, key in (("manual", "subtitles"), ("automatic", "automatic_captions")):
        tracks = {k: v for k, v in (info.get(key) or {}).items() if v and k != "live_chat"}
        if not tracks: continue
        choices = sorted(tracks)
        if language != "auto":
            choices = [x for x in choices if x == language or x.split("-")[0] == language]
            if not choices: continue
        elif info.get("language") in tracks:
            choices = [info["language"]] + [x for x in choices if x != info["language"]]
        elif "en" in tracks:
            choices = ["en"] + [x for x in choices if x != "en"]
        return {"kind": kind, "language": choices[0]}
    return None


def metadata(url: str) -> dict:
    validate_youtube_url(url)
    result = run([*common_args(), "--dump-single-json", "--skip-download", "--", url])
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "yt-dlp metadata failed")
    value = json.loads(result.stdout)
    if not isinstance(value, dict) or value.get("entries") is not None:
        raise RuntimeError("yt-dlp returned non-video metadata")
    return value


def fetch_caption(url: str, info: dict, run_dir: Path, language: str = "auto") -> tuple[Path | None, dict | None]:
    track = select_caption(info, language)
    if not track: return None, None
    output = str(run_dir / "caption.%(ext)s")
    switch = "--write-subs" if track["kind"] == "manual" else "--write-auto-subs"
    result = run([*common_args(), "--skip-download", switch, "--sub-langs", track["language"],
                  "--sub-format", "vtt", "-o", output, "--", url])
    if result.returncode: return None, track
    files = sorted(run_dir.glob("caption*.vtt"))
    return (files[0] if files and files[0].stat().st_size else None), track


def fetch_media(url: str, run_dir: Path, *, duration: str | int | float | None = None) -> Path:
    if duration is not None:
        try:
            seconds = float(duration)
        except (TypeError, ValueError):
            seconds = None
        if seconds is not None and math.isfinite(seconds) and seconds > MAX_MEDIA_DURATION_SECONDS:
            raise RuntimeError("YouTube media exceeds the 4-hour duration budget")
    output = str(run_dir / "media.%(ext)s")
    result = run([*common_args(), "--match-filters", f"duration <= {MAX_MEDIA_DURATION_SECONDS}",
                  "--max-filesize", str(MAX_MEDIA_BYTES), "--no-write-subs", "--no-write-auto-subs", "-f",
                  "bv*[height<=720]+ba/b[height<=720]", "--merge-output-format", "mp4", "-o", output, "--", url], timeout=1800)
    if result.returncode: raise RuntimeError(result.stderr.strip() or "yt-dlp media download failed")
    files = [p for p in sorted(run_dir.glob("media.*")) if p.suffix not in {".part", ".ytdl", ".json", ".vtt"}]
    if len(files) != 1:
        raise RuntimeError("yt-dlp did not produce exactly one media file within the 2 GiB and 4-hour budgets")
    media = files[0]
    media_stat = media.lstat()
    if not stat.S_ISREG(media_stat.st_mode):
        raise RuntimeError("yt-dlp media output is not a regular file")
    if media_stat.st_size > MAX_MEDIA_BYTES:
        media.unlink()
        raise RuntimeError("YouTube media exceeds the 2 GiB download budget; oversized output was removed")
    if not media_stat.st_size:
        raise RuntimeError("yt-dlp produced an empty media file")
    return media
