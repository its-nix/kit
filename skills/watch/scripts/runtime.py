"""Process and deterministic JSON helpers (Python 3.11 stdlib only)."""
from __future__ import annotations
import json, os, signal, subprocess, tempfile, time
from pathlib import Path


def command_environment(cmd: list[str]) -> dict[str, str]:
    environment = dict(os.environ)
    if Path(cmd[0]).name == "yt-dlp":
        for key in list(environment):
            if key.lower() in {"http_proxy", "https_proxy", "all_proxy", "no_proxy"}:
                environment.pop(key)
    return environment


def _process_group_exists(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True

    # Linux keeps dead orphaned descendants in their process group until PID 1
    # reaps them. They are quiescent, so do not report those zombies as live.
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
        # Reap the leader promptly, but continue checking its captured group for
        # descendants which can survive any leader return code.
        process.poll()
        if not _process_group_exists(pgid):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.01)


def stop_process_group(process: subprocess.Popen[bytes], pgid: int, *,
                       term_grace: float = 2, kill_grace: float = 2,
                       label: str = "process", failure_note: str = "") -> None:
    """Terminate a captured isolated process group and always reap its leader."""
    if pgid <= 1 or pgid == os.getpgrp() or pgid != process.pid:
        raise RuntimeError("refusing to terminate an unverified process group")

    shutdown_error = None
    try:
        try:
            os.killpg(pgid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        if not _wait_for_process_group_exit(process, pgid, term_grace):
            try:
                os.killpg(pgid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if not _wait_for_process_group_exit(process, pgid, kill_grace):
                shutdown_error = RuntimeError(f"{label} group {pgid} remained after SIGKILL{failure_note}")
    finally:
        if process.poll() is None:
            try:
                process.kill()
            except ProcessLookupError:
                pass
        try:
            process.wait(timeout=kill_grace)
        except subprocess.TimeoutExpired:
            shutdown_error = RuntimeError(f"{label} leader {process.pid} could not be reaped{failure_note}")

    if shutdown_error is not None:
        raise shutdown_error


def run(cmd: list[str], *, timeout: int | float = 120) -> subprocess.CompletedProcess[str]:
    if not isinstance(cmd, list) or not cmd or not all(isinstance(x, str) for x in cmd):
        raise TypeError("command must be a nonempty string array")
    with tempfile.TemporaryFile() as stdout_file, tempfile.TemporaryFile() as stderr_file:
        try:
            process = subprocess.Popen(
                cmd, shell=False, stdout=stdout_file, stderr=stderr_file,
                env=command_environment(cmd), start_new_session=True,
            )
        except OSError as exc:
            raise RuntimeError(f"cannot run {cmd[0]}: {exc}") from exc

        pgid = process.pid
        try:
            actual_pgid = os.getpgid(process.pid)
        except ProcessLookupError:
            # start_new_session is applied in the child before exec. A very
            # short-lived leader can disappear before this verification.
            actual_pgid = pgid
        if actual_pgid != pgid:
            process.kill()
            process.wait()
            raise RuntimeError(f"{cmd[0]} did not start in an isolated process group")

        timeout_error = None
        try:
            process.wait(timeout=timeout)
        except subprocess.TimeoutExpired as exc:
            timeout_error = exc
        except BaseException:
            stop_process_group(process, pgid, term_grace=0.25, label=cmd[0])
            raise

        # Quiesce the isolated group even after a successful or nonzero leader
        # exit: helpers can otherwise retain output handles and mutate files.
        stop_process_group(process, pgid, term_grace=0.25, label=cmd[0])
        if timeout_error is not None:
            raise RuntimeError(f"{cmd[0]} timed out after {timeout}s") from timeout_error

        stdout_file.seek(0); stderr_file.seek(0)
        stdout = stdout_file.read().decode("utf-8", "replace")
        stderr = stderr_file.read().decode("utf-8", "replace")
        return subprocess.CompletedProcess(cmd, process.returncode, stdout, stderr)


def write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
