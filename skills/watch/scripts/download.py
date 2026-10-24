"""Anonymous, configuration-isolated YouTube acquisition via yt-dlp."""
from __future__ import annotations
import json, math, os, re, signal, stat, subprocess, tempfile, time
from pathlib import Path
from urllib.parse import urlsplit
from runtime import command_environment, run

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


class AcquisitionError(RuntimeError):
    """An anonymous yt-dlp acquisition failure with trusted classification."""

    def __init__(self, message: str, *, blocked: bool = False):
        super().__init__(message)
        self.blocked = blocked

    @classmethod
    def from_ytdlp(cls, message: str) -> "AcquisitionError":
        return cls(message, blocked=_blocked(message))


def _owned_media_entries(run_dir: Path) -> list[tuple[Path, os.stat_result]]:
    """Return direct media.* entries using lexical names and no link following."""
    entries = []
    with os.scandir(run_dir) as directory:
        for entry in directory:
            if entry.name == "media" or entry.name.startswith("media."):
                try:
                    entries.append((Path(entry.path), entry.stat(follow_symlinks=False)))
                except FileNotFoundError:
                    pass
    return entries


def _owned_media_bytes(run_dir: Path) -> int:
    return sum(item.st_size for _, item in _owned_media_entries(run_dir)
               if not stat.S_ISDIR(item.st_mode))


def _cleanup_owned_media(run_dir: Path) -> None:
    for path, item in _owned_media_entries(run_dir):
        if not stat.S_ISDIR(item.st_mode):
            try:
                path.unlink()
            except FileNotFoundError:
                pass


def _process_group_exists(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

    # Linux keeps an orphaned, already-dead child in its process group until
    # PID 1 reaps it. Such a zombie cannot create output, and some container
    # init processes do not reap promptly, so do not mistake zombies for a
    # process that survived shutdown.
    proc = Path("/proc")
    if proc.is_dir():
        try:
            entries = list(os.scandir(proc))
        except OSError:
            return True
        for entry in entries:
            if not entry.name.isdigit():
                continue
            try:
                fields = Path(entry.path, "stat").read_text(encoding="ascii").rsplit(")", 1)[1].split()
                state, member_pgid = fields[0], int(fields[2])
            except (OSError, IndexError, ValueError):
                continue
            if member_pgid == pgid and state not in {"Z", "X"}:
                return True
        return False
    return True


def _wait_for_process_group_exit(process: subprocess.Popen[bytes], pgid: int,
                                 timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while True:
        # Reap the leader as soon as it exits. On systems without /proc, a
        # terminated but unreaped leader still makes killpg(pgid, 0) succeed.
        # Continue probing the group after polling because descendants may
        # remain alive after their leader has gone.
        process.poll()
        if not _process_group_exists(pgid):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.01)


def _stop_process_group(process: subprocess.Popen[bytes], pgid: int) -> None:
    """Terminate a captured isolated process group and always reap its leader."""
    if pgid <= 1 or pgid == os.getpgrp() or pgid != process.pid:
        raise RuntimeError("refusing to terminate an unverified process group")

    shutdown_error = None
    try:
        try:
            os.killpg(pgid, signal.SIGTERM)
        except ProcessLookupError:
            pass

        if not _wait_for_process_group_exit(process, pgid, 2):
            try:
                os.killpg(pgid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if not _wait_for_process_group_exit(process, pgid, 2):
                shutdown_error = RuntimeError(
                    f"download process group {pgid} remained after SIGKILL; media outputs were not removed"
                )
    finally:
        if process.poll() is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            shutdown_error = RuntimeError(
                f"download process leader {process.pid} could not be reaped; media outputs were not removed"
            )

    if shutdown_error is not None:
        raise shutdown_error


def _budget_label(max_bytes: int) -> str:
    return "2 GiB" if max_bytes == MAX_MEDIA_BYTES else f"{max_bytes}-byte"


def run_media_download(cmd: list[str], run_dir: Path, *, timeout: int,
                       max_bytes: int, poll_interval: float) -> subprocess.CompletedProcess[str]:
    """Run yt-dlp while enforcing a cumulative transaction media budget."""
    if not isinstance(cmd, list) or not cmd or not all(isinstance(x, str) for x in cmd):
        raise TypeError("command must be a nonempty string array")
    started = time.monotonic()
    with tempfile.TemporaryFile() as stdout_file, tempfile.TemporaryFile() as stderr_file:
        try:
            process = subprocess.Popen(
                cmd, shell=False, stdout=stdout_file, stderr=stderr_file,
                env=command_environment(["yt-dlp"]), start_new_session=True,
            )
            pgid = process.pid
            try:
                actual_pgid = os.getpgid(process.pid)
            except ProcessLookupError:
                actual_pgid = pgid
            if actual_pgid != pgid:
                process.wait()
                raise RuntimeError("download process did not start in an isolated process group")
        except OSError as exc:
            raise RuntimeError(f"cannot run {cmd[0]}: {exc}") from exc

        failure = None
        try:
            while process.poll() is None:
                if _owned_media_bytes(run_dir) > max_bytes:
                    failure = f"YouTube media exceeds the aggregate {_budget_label(max_bytes)} download budget"
                    break
                if time.monotonic() - started >= timeout:
                    failure = f"{cmd[0]} timed out after {timeout}s"
                    break
                time.sleep(poll_interval)
            if failure is None and _owned_media_bytes(run_dir) > max_bytes:
                failure = f"YouTube media exceeds the aggregate {_budget_label(max_bytes)} download budget"
        except BaseException:
            _stop_process_group(process, pgid)
            _cleanup_owned_media(run_dir)
            raise
        # process.poll() above reaps a completed leader, but descendants can
        # remain in its isolated process group. Quiesce the captured group on
        # every exit path before reading outputs or allowing their cleanup.
        _stop_process_group(process, pgid)
        # A TERM-ignoring descendant can add fragments during the shutdown
        # grace period. Recheck the whole transaction only after the group is
        # gone, overriding an earlier failure only when there is a real overrun.
        if _owned_media_bytes(run_dir) > max_bytes:
            failure = f"YouTube media exceeds the aggregate {_budget_label(max_bytes)} download budget"

        stdout_file.seek(0); stderr_file.seek(0)
        stdout = stdout_file.read().decode("utf-8", "replace")
        stderr = stderr_file.read().decode("utf-8", "replace")
        if failure is not None:
            _cleanup_owned_media(run_dir)
            raise RuntimeError(failure + "; transaction media outputs were removed")
        return subprocess.CompletedProcess(cmd, process.returncode, stdout, stderr)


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


def _blocked(message: str) -> bool:
    lower = message.lower()
    return any(phrase in lower for phrase in BLOCKED_PHRASES) or bool(
        re.search(r"(?:http error|status(?: code)?)\s*403\b", lower)
    )


def _failure(stderr: str, fallback: str) -> AcquisitionError:
    return AcquisitionError.from_ytdlp(stderr.strip() or fallback)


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
    try:
        result = run([*common_args(), "--dump-single-json", "--skip-download", "--", url])
    except RuntimeError as exc:
        raise AcquisitionError(str(exc)) from exc
    if result.returncode:
        raise _failure(result.stderr, "yt-dlp metadata failed")
    value = json.loads(result.stdout)
    if not isinstance(value, dict) or value.get("entries") is not None:
        raise AcquisitionError("yt-dlp returned non-video metadata")
    return value


def fetch_caption(url: str, info: dict, run_dir: Path, language: str = "auto") -> tuple[Path | None, dict | None]:
    track = select_caption(info, language)
    if not track: return None, None
    output = str(run_dir / "caption.%(ext)s")
    switch = "--write-subs" if track["kind"] == "manual" else "--write-auto-subs"
    try:
        result = run([*common_args(), "--skip-download", switch, "--sub-langs", track["language"],
                      "--sub-format", "vtt", "-o", output, "--", url])
    except RuntimeError as exc:
        raise AcquisitionError(str(exc)) from exc
    if result.returncode:
        raise _failure(result.stderr, "yt-dlp caption download failed")
    files = sorted(run_dir.glob("caption*.vtt"))
    return (files[0] if files and files[0].stat().st_size else None), track


def fetch_media(url: str, run_dir: Path, *, duration: str | int | float | None = None,
                _max_bytes: int = MAX_MEDIA_BYTES, _poll_interval: float = 0.1) -> Path:
    if duration is not None:
        try:
            seconds = float(duration)
        except (TypeError, ValueError):
            seconds = None
        if seconds is not None and math.isfinite(seconds) and seconds > MAX_MEDIA_DURATION_SECONDS:
            raise AcquisitionError("YouTube media exceeds the 4-hour duration budget")
    output = str(run_dir / "media.%(ext)s")
    try:
        result = run_media_download(
            [*common_args(), "--match-filters", f"duration <= {MAX_MEDIA_DURATION_SECONDS}",
             "--max-filesize", str(_max_bytes), "--no-write-subs", "--no-write-auto-subs", "-f",
             "bv*[height<=720]+ba/b[height<=720]", "--merge-output-format", "mp4", "-o", output, "--", url],
            run_dir, timeout=1800, max_bytes=_max_bytes, poll_interval=_poll_interval,
        )
    except RuntimeError as exc:
        raise AcquisitionError(str(exc)) from exc
    if result.returncode:
        _cleanup_owned_media(run_dir)
        raise _failure(result.stderr, "yt-dlp media download failed")
    files = [p for p in sorted(run_dir.glob("media.*")) if p.suffix not in {".part", ".ytdl", ".json", ".vtt"}]
    if len(files) != 1:
        _cleanup_owned_media(run_dir)
        raise AcquisitionError("yt-dlp did not produce exactly one media file within the 2 GiB and 4-hour budgets")
    media = files[0]
    media_stat = media.lstat()
    if not stat.S_ISREG(media_stat.st_mode):
        _cleanup_owned_media(run_dir)
        raise AcquisitionError("yt-dlp media output is not a regular file")
    if media_stat.st_size > _max_bytes:
        _cleanup_owned_media(run_dir)
        raise AcquisitionError("YouTube media exceeds the 2 GiB download budget; oversized output was removed")
    if not media_stat.st_size:
        _cleanup_owned_media(run_dir)
        raise AcquisitionError("yt-dlp produced an empty media file")
    return media
