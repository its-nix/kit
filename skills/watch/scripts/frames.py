"""Bounded visual evidence extraction with actual FFmpeg timestamps."""
from __future__ import annotations
import hashlib, json, math, re
from pathlib import Path
from runtime import run

PTS = re.compile(r"pts_time:([-+0-9.eE]+)")


def parse_time(value: str | None) -> float | None:
    if value is None or value == "": return None
    try:
        parts = value.split(":")
        if len(parts) > 3: raise ValueError
        nums = [float(x) for x in parts]
        if any(not math.isfinite(x) or x < 0 for x in nums): raise ValueError
        if len(nums) > 1 and any(x >= 60 for x in nums[1:]): raise ValueError
        return sum(x * 60 ** i for i, x in enumerate(reversed(nums)))
    except ValueError as exc:
        raise ValueError("time must be finite non-negative SS, MM:SS, or HH:MM:SS") from exc


def validate(max_frames: int, start: float | None, end: float | None) -> None:
    if not isinstance(max_frames, int) or not 1 <= max_frames <= 100:
        raise ValueError("max_frames must be an integer from 1 through 100")
    if start is not None and (not math.isfinite(start) or start < 0): raise ValueError("start must be finite and non-negative")
    if end is not None and (not math.isfinite(end) or end < 0): raise ValueError("end must be finite and non-negative")
    if end is not None and end <= (start or 0): raise ValueError("end must be greater than start")


def probe(media: Path) -> dict:
    result = run(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", str(media)], timeout=30)
    if result.returncode: raise RuntimeError(f"ffprobe failed: {result.stderr.strip()}")
    value = json.loads(result.stdout); duration = float(value["format"]["duration"])
    if not math.isfinite(duration) or duration <= 0: raise RuntimeError("ffprobe returned invalid duration")
    video = next((x for x in value.get("streams", []) if x.get("codec_type") == "video"), None)
    return {"duration_seconds": duration, "width": video.get("width") if video else None,
            "height": video.get("height") if video else None, "has_video": video is not None}


def _dedupe(frames: list[dict]) -> list[dict]:
    seen = set(); kept = []
    for frame in frames:
        digest = hashlib.sha256(Path(frame["path"]).read_bytes()).digest()
        if digest in seen:
            Path(frame["path"]).unlink(missing_ok=True)
        else:
            seen.add(digest); kept.append(frame)
    for index, frame in enumerate(kept): frame["index"] = index
    return kept


def extract(media: Path, out_dir: Path, *, strategy: str = "scene", max_frames: int = 48,
            start: float | None = None, end: float | None = None, resolution: int = 640) -> tuple[list[dict], dict]:
    validate(max_frames, start, end)
    if strategy not in {"scene", "keyframe", "uniform"}: raise ValueError("strategy must be scene, keyframe, or uniform")
    meta = probe(media); duration = min(meta["duration_seconds"], end) - (start or 0) if end else meta["duration_seconds"] - (start or 0)
    if duration <= 0: raise ValueError("requested range is outside the media")
    out_dir.mkdir(parents=True, exist_ok=True)
    rate = min(2.0, max_frames / duration)
    selector = {"scene": "select='eq(n\\,0)+gt(scene\\,0.20)'",
                "keyframe": "select='eq(pict_type\\,I)'",
                "uniform": f"fps={rate:.12g}"}[strategy]

    def extract_with(selector_value: str):
        vf = f"{selector_value},scale='min({resolution},iw)':-2,showinfo"
        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "info", "-y"]
        if start is not None: cmd += ["-ss", f"{start:.6f}"]
        if end is not None: cmd += ["-to", f"{end:.6f}"]
        cmd += ["-i", str(media), "-vf", vf, "-fps_mode", "vfr", "-frames:v", str(max_frames),
                "-q:v", "4", str(out_dir / "frame_%04d.jpg")]
        return run(cmd, timeout=1800)

    result = extract_with(selector)
    if result.returncode: raise RuntimeError(f"ffmpeg frame extraction failed: {result.stderr.strip()[-1000:]}")
    files = sorted(out_dir.glob("frame_*.jpg")); stamps = [float(x) for x in PTS.findall(result.stderr)]
    fallback = None
    if strategy in {"keyframe", "uniform"} and not files and not stamps:
        result = extract_with("select='eq(n\\,0)'")
        if result.returncode: raise RuntimeError(f"ffmpeg fallback frame extraction failed: {result.stderr.strip()[-1000:]}")
        files = sorted(out_dir.glob("frame_*.jpg")); stamps = [float(x) for x in PTS.findall(result.stderr)]
        fallback = "first-decoded-frame"
    if not files or len(stamps) < len(files): raise RuntimeError("ffmpeg did not provide frames with timestamps")
    offset = start or 0.0
    reason = f"{strategy}-fallback" if fallback else strategy
    frames = [{"index": i, "timestamp_seconds": round(offset + stamps[i], 6), "path": str(path), "reason": reason}
              for i, path in enumerate(files)]
    frames = _dedupe(frames)
    return frames, {**meta, "strategy": strategy, "frame_cap": max_frames, "frame_count": len(frames),
                    "focus": {"start": start, "end": end}, "fallback": fallback}
