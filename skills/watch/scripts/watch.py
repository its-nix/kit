#!/usr/bin/env python3
"""Create a persistent, bounded evidence bundle from YouTube or a local video."""
from __future__ import annotations
import argparse, json, tempfile
from pathlib import Path
from urllib.parse import urlsplit
from download import CLIENT_KEY, AcquisitionError, fetch_caption, fetch_media, metadata, validate_youtube_url
from frames import extract, parse_time
from local_whisper import transcribe
from runtime import write_json
from transcript import parse_vtt, save_transcript

EXIT_FAILED, EXIT_BLOCKED = 1, 4


def report_text(status: dict) -> str:
    lines = [f"watch: {status['status']}", f"bundle: {status['run_dir']}",
             f"source: {status['source_kind']}", f"transcript: {status['transcript']['state']}",
             f"frames: {status['frames']['count']}"]
    if status.get("message"): lines.append(f"message: {status['message']}")
    return "\n".join(lines) + "\n"


def new_run(output: Path | None) -> Path:
    if output:
        output = output.expanduser().resolve()
        output.mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(prefix="watch-", dir=output))
    return Path(tempfile.mkdtemp(prefix="watch-"))


def execute(args: argparse.Namespace) -> tuple[dict, int]:
    run_dir = new_run(args.output_dir)
    local_source = Path(args.source).expanduser()
    is_url = not local_source.is_file() and bool(urlsplit(args.source).scheme)
    transcript_only = args.transcript_only
    status = {"schema_version": 1, "status": "FAILED", "run_dir": str(run_dir),
              "source_kind": "youtube" if is_url else "local", "message": "",
              "transcript": {"state": "missing", "kind": None, "cue_count": 0},
              "frames": {"state": "skipped" if transcript_only else "missing", "count": 0},
              "coverage": {"requested": {"start": args.start, "end": args.end},
                           "transcript": {}, "frames": {}},
              "errors": []}
    media = None
    cues = []
    frame_list = []
    info = {}
    acquisition_blocked = False
    media_acquired = False

    try:
        if is_url:
            validate_youtube_url(args.source)
            try:
                raw = metadata(args.source)
                info = {k: raw.get(k) for k in ("title", "uploader", "duration", "webpage_url", "id")}
                if raw.get(CLIENT_KEY):
                    info["player_client"] = raw[CLIENT_KEY]
                try:
                    caption, track = fetch_caption(args.source, raw, run_dir, args.language)
                    if caption:
                        cues = parse_vtt(caption.read_text(encoding="utf-8", errors="replace"))
                        if cues:
                            track = track or {}
                            provenance = {"kind": "youtube-caption", "track_kind": track.get("kind")}
                            provenance.update({key: value for key, value in track.items() if key != "kind"})
                            save_transcript(run_dir, cues, provenance)
                except AcquisitionError as exc:
                    message = str(exc)
                    status["errors"].append(message)
                    acquisition_blocked = acquisition_blocked or exc.blocked
                except (ValueError, RuntimeError, OSError, json.JSONDecodeError) as exc:
                    status["errors"].append(str(exc))

                if not (transcript_only and cues):
                    try:
                        media = fetch_media(args.source, run_dir, duration=raw.get("duration"),
                                            client=raw.get(CLIENT_KEY))
                        media_acquired = media is not None
                    except AcquisitionError as exc:
                        message = str(exc)
                        status["errors"].append(message)
                        acquisition_blocked = acquisition_blocked or exc.blocked
                        if not transcript_only:
                            status["frames"]["state"] = "blocked" if acquisition_blocked else "error"
                    except RuntimeError as exc:
                        message = str(exc)
                        status["errors"].append(message)
                        if not transcript_only:
                            status["frames"]["state"] = "blocked" if acquisition_blocked else "error"
            except AcquisitionError as exc:
                message = str(exc)
                status["errors"].append(message)
                acquisition_blocked = acquisition_blocked or exc.blocked
                if not transcript_only:
                    status["frames"]["state"] = "blocked" if acquisition_blocked else "error"
            except (ValueError, RuntimeError, OSError, json.JSONDecodeError) as exc:
                status["errors"].append(str(exc))
                if not transcript_only:
                    status["frames"]["state"] = "blocked" if acquisition_blocked else "error"
        else:
            source = Path(args.source).expanduser().resolve()
            if not source.is_file():
                raise ValueError(f"local file does not exist: {source}")
            media = source
            info = {"title": source.name, "local_path": str(source)}

        if media and not cues:
            try:
                cues = transcribe(media, run_dir, model=args.model,
                                  language=None if args.language == "auto" else args.language)
                if cues:
                    save_transcript(run_dir, cues, {"kind": "local-openai-whisper-cli", "model": args.model})
            except (ValueError, RuntimeError, OSError, json.JSONDecodeError) as exc:
                status["errors"].append(str(exc))

        if cues:
            transcript_data = json.loads((run_dir / "transcript.json").read_text(encoding="utf-8"))
            status["transcript"] = {"state": "available", "kind": transcript_data["provenance"]["kind"],
                                    "cue_count": len(cues)}
            status["coverage"]["transcript"] = {"first_cue": cues[0]["start"],
                                                  "last_cue": cues[-1]["end"]}

        if media and not transcript_only:
            try:
                frame_list, frame_meta = extract(media, run_dir / "frames", strategy=args.strategy,
                                                 max_frames=args.max_frames, start=args.start, end=args.end,
                                                 resolution=args.resolution)
                write_json(run_dir / "frames.json", {"metadata": frame_meta, "frames": frame_list,
                           "cue_timestamps": [c["start"] for c in cues] if len(cues) <= args.max_frames else []})
                status["frames"] = {"state": "available", "count": len(frame_list)}
                if frame_list:
                    status["coverage"]["frames"] = {
                        "first_timestamp": frame_list[0]["timestamp_seconds"],
                        "last_timestamp": frame_list[-1]["timestamp_seconds"],
                    }
            except (ValueError, RuntimeError, OSError, json.JSONDecodeError) as exc:
                message = str(exc)
                status["errors"].append(message)
                status["frames"] = {"state": "error", "count": 0}

        has_transcript = bool(cues)
        has_frames = bool(frame_list)
        usable_evidence = has_transcript or has_frames
        requested_complete = has_transcript and (transcript_only or has_frames)
        if requested_complete and not status["errors"]:
            status.update(status="COMPLETE", message="Evidence bundle created.")
        elif usable_evidence:
            status.update(status="PARTIAL", message="Partial evidence bundle created; inspect status.json for coverage and errors.")
        elif acquisition_blocked and not media_acquired:
            status.update(status="BLOCKED", message="Anonymous YouTube retrieval was blocked. Provide an existing local video file; authentication or bypass is not supported.")
        else:
            status.update(status="FAILED", message=status["errors"][-1] if status["errors"] else "No usable evidence was produced.")

        if status["status"] in {"COMPLETE", "PARTIAL"}:
            code = 0
        elif status["status"] == "BLOCKED":
            code = EXIT_BLOCKED
        else:
            code = EXIT_FAILED
    except (ValueError, RuntimeError, OSError, json.JSONDecodeError) as exc:
        status["errors"].append(str(exc))
        status["message"] = str(exc)
        code = EXIT_FAILED

    status["metadata"] = info
    write_json(run_dir / "metadata.json", info)
    write_json(run_dir / "status.json", status)
    (run_dir / "report.txt").write_text(report_text(status), encoding="utf-8")
    return status, code


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Bounded local evidence from public anonymous YouTube or a local video")
    p.add_argument("source"); p.add_argument("--output-dir", type=Path)
    p.add_argument("--language", default="auto"); p.add_argument("--model", default="base")
    p.add_argument("--strategy", choices=("scene", "keyframe", "uniform"), default="scene")
    p.add_argument("--max-frames", type=int, default=48); p.add_argument("--resolution", type=int, default=640)
    p.add_argument("--start", type=parse_time); p.add_argument("--end", type=parse_time)
    p.add_argument("--transcript-only", action="store_true",
                   help="produce a transcript without extracting frames; native captions avoid media download")
    return p


def main() -> int:
    args = parser().parse_args()
    if not 1 <= args.max_frames <= 100: parser().error("--max-frames must be from 1 through 100")
    if not 2 <= args.resolution <= 1280: parser().error("--resolution must be from 2 through 1280")
    if args.end is not None and args.end <= (args.start or 0): parser().error("--end must be greater than --start")
    status, code = execute(args); print(report_text(status), end=""); return code


if __name__ == "__main__": raise SystemExit(main())
