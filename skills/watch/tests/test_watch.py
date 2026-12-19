import argparse, json, os, signal, subprocess, sys, tempfile, textwrap, time, unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch


@contextmanager
def resolved_temporary_directory():
    """Yield a canonical temp path (macOS exposes /var via a symlink)."""
    with tempfile.TemporaryDirectory() as directory:
        yield Path(directory).resolve()

SCRIPTS = Path(__file__).parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import download, frames, local_whisper, runtime, transcript, watch


class DownloadTests(unittest.TestCase):
    def test_youtube_allowlist(self):
        for value in ("https://youtube.com/watch?v=x", "https://youtu.be/x", "https://www.youtube-nocookie.com/embed/x"):
            self.assertEqual(download.validate_youtube_url(value), value)
        for value in ("http://youtube.com/x", "https://evil.example/x", "https://youtube.com.evil/x", "https://u:p@youtube.com/x", "file:///tmp/x"):
            with self.assertRaises((ValueError, ValueError)): download.validate_youtube_url(value)

    def test_exact_anonymous_flags_and_separator(self):
        with patch.object(download, "run") as called:
            called.return_value.returncode = 1; called.return_value.stderr = "failed"
            with self.assertRaises(RuntimeError): download.metadata("https://youtu.be/x")
        cmd = called.call_args.args[0]
        for flag in ("--ignore-config", "--no-update", "--no-playlist", "--no-cache-dir", "--no-cookies", "--no-cookies-from-browser", "--no-plugin-dirs", "--no-exec", "--no-remote-components", "--js-runtimes"):
            self.assertIn(flag, cmd)
        self.assertEqual(cmd[-2:], ["--", "https://youtu.be/x"])
        self.assertEqual(cmd[cmd.index("--proxy") + 1], "")

    def test_blocked_metadata_retries_once_with_the_embedded_client(self):
        blocked = argparse.Namespace(returncode=1, stdout="", stderr="Sign in to confirm you're not a bot")
        ok = argparse.Namespace(returncode=0, stdout=json.dumps({"id": "x"}), stderr="")
        with patch.object(download, "run", side_effect=[blocked, ok]) as called:
            value = download.metadata("https://youtu.be/x")
        self.assertEqual(value[download.CLIENT_KEY], "web_embedded")
        first, second = (c.args[0] for c in called.call_args_list)
        self.assertNotIn("--extractor-args", first)
        self.assertEqual(second[second.index("--extractor-args") + 1], "youtube:player_client=web_embedded")
        for flag in ("--no-cookies", "--no-cookies-from-browser", "--no-remote-components"):
            self.assertIn(flag, second)
        self.assertEqual(second[second.index("--proxy") + 1], "")
        self.assertEqual(second[-2:], ["--", "https://youtu.be/x"])

    def test_ordinary_metadata_failure_is_not_retried(self):
        failure = argparse.Namespace(returncode=1, stdout="", stderr="connection reset")
        with patch.object(download, "run", return_value=failure) as called:
            with self.assertRaises(download.AcquisitionError) as raised:
                download.metadata("https://youtu.be/x")
        self.assertFalse(raised.exception.blocked)
        self.assertEqual(called.call_count, 1)

    def test_blocked_on_both_clients_stays_blocked(self):
        blocked = argparse.Namespace(returncode=1, stdout="", stderr="Sign in to confirm you're not a bot")
        late = argparse.Namespace(returncode=1, stdout="", stderr="HTTP Error 403: Forbidden")
        with patch.object(download, "run", side_effect=[blocked, late]) as called:
            with self.assertRaises(download.AcquisitionError) as raised:
                download.metadata("https://youtu.be/x")
        self.assertTrue(raised.exception.blocked)
        self.assertIn("not a bot", str(raised.exception))
        self.assertEqual(called.call_count, 2)

    def test_captions_and_media_use_the_client_that_answered(self):
        info = {"subtitles": {"en": [{}]}, download.CLIENT_KEY: "web_embedded"}
        with tempfile.TemporaryDirectory() as directory, patch.object(download, "run") as called:
            called.return_value = argparse.Namespace(returncode=0, stdout="", stderr="")
            download.fetch_caption("https://youtu.be/x", info, Path(directory))
        cmd = called.call_args.args[0]
        self.assertEqual(cmd[cmd.index("--extractor-args") + 1], "youtube:player_client=web_embedded")
        with resolved_temporary_directory() as run_dir, \
             patch.object(download, "run_media_download") as media:
            media.return_value = argparse.Namespace(returncode=1, stdout="", stderr="connection reset")
            with self.assertRaises(download.AcquisitionError):
                download.fetch_media("https://youtu.be/x", run_dir, client="web_embedded")
        cmd = media.call_args.args[0]
        self.assertEqual(cmd[cmd.index("--extractor-args") + 1], "youtube:player_client=web_embedded")

    def test_caption_prefers_manual_and_language(self):
        info = {"subtitles": {"fr": [{}], "en": [{}]}, "automatic_captions": {"en": [{}]}}
        self.assertEqual(download.select_caption(info), {"kind": "manual", "language": "en"})
        self.assertEqual(download.select_caption(info, "fr"), {"kind": "manual", "language": "fr"})

    def test_caption_download_failure_preserves_stderr(self):
        info = {"subtitles": {"en": [{}]}}
        with tempfile.TemporaryDirectory() as directory, patch.object(download, "run") as called:
            called.return_value = argparse.Namespace(
                returncode=1, stdout="", stderr="HTTP Error 403: Forbidden\n",
            )
            with self.assertRaisesRegex(RuntimeError, "HTTP Error 403: Forbidden"):
                download.fetch_caption("https://youtu.be/x", info, Path(directory))

    def test_ytdlp_failures_carry_typed_blocked_provenance(self):
        cases = (
            ("metadata", "HTTP Error 403: Forbidden", True),
            ("metadata", "Requested format is not available", False),
            ("caption", "Sign in to confirm you are not a bot", True),
            ("caption", "caption connection reset", False),
            ("media", "Private video", True),
            ("media", "No supported JavaScript runtime could be found", False),
        )
        for operation, message, expected_blocked in cases:
            with self.subTest(operation=operation, message=message), tempfile.TemporaryDirectory() as directory:
                failure = argparse.Namespace(returncode=1, stdout="", stderr=message)
                run_dir = Path(directory)
                if operation == "metadata":
                    target = patch.object(download, "run", return_value=failure)
                    call = lambda: download.metadata("https://youtu.be/x")
                elif operation == "caption":
                    target = patch.object(download, "run", return_value=failure)
                    call = lambda: download.fetch_caption(
                        "https://youtu.be/x", {"subtitles": {"en": [{}]}}, run_dir,
                    )
                else:
                    target = patch.object(download, "run_media_download", return_value=failure)
                    call = lambda: download.fetch_media("https://youtu.be/x", run_dir)
                with target, self.assertRaises(download.AcquisitionError) as raised:
                    call()
                self.assertEqual(str(raised.exception), message)
                self.assertEqual(raised.exception.blocked, expected_blocked)

    def test_process_group_shutdown_rejects_uncaptured_group(self):
        process = argparse.Namespace(pid=12345)
        with patch.object(runtime.os, "killpg") as killpg, \
             self.assertRaisesRegex(RuntimeError, "unverified process group"):
            runtime.stop_process_group(process, 12346)
        killpg.assert_not_called()

    def test_process_group_shutdown_reaps_leader_during_portable_grace_loop(self):
        class ExitedLeader:
            pid = 12345
            returncode = None

            def poll(self):
                self.returncode = 0
                return self.returncode

            def wait(self, timeout):
                return self.returncode

        process = ExitedLeader()
        group_probes = []

        def group_exists(_pgid):
            group_probes.append(process.returncode)
            return process.returncode is None

        with patch.object(runtime.os, "getpgrp", return_value=999), \
             patch.object(runtime.os, "killpg") as killpg, \
             patch.object(runtime, "_process_group_exists", side_effect=group_exists):
            runtime.stop_process_group(process, process.pid)

        self.assertEqual(group_probes, [0])
        killpg.assert_called_once_with(process.pid, runtime.signal.SIGTERM)

    def test_process_group_shutdown_reaps_actual_leader_only_group(self):
        process = runtime.subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            start_new_session=True,
        )
        try:
            runtime.stop_process_group(process, process.pid)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()

        self.assertIsNotNone(process.returncode)
        with self.assertRaises(ProcessLookupError):
            os.killpg(process.pid, 0)

    def test_blocked_classification(self):
        for text in (
            "Private video",
            "This video is only available to members of this channel",
            "Sign in to confirm you’re not a bot",
            "This video may be inappropriate for some users. Sign in to confirm your age",
            "DRM protected",
            "HTTP Error 403: Forbidden",
        ):
            with self.subTest(text=text):
                self.assertTrue(download.AcquisitionError.from_ytdlp(text).blocked)

    def test_ordinary_ytdlp_failures_are_not_blocked(self):
        for text in (
            "Requested format is not available",
            "No supported JavaScript runtime could be found",
            "Video unavailable",
            "Remote component is unavailable",
            "connection reset",
        ):
            with self.subTest(text=text):
                self.assertFalse(download.AcquisitionError.from_ytdlp(text).blocked)

    def test_media_download_has_exact_size_and_duration_budgets(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory)

            def downloaded(_cmd, _run_dir, **_kwargs):
                (run_dir / "media.mp4").write_bytes(b"video")
                return argparse.Namespace(returncode=0, stdout="", stderr="")

            with patch.object(download, "run_media_download", side_effect=downloaded) as called:
                media = download.fetch_media("https://youtu.be/x", run_dir)

        self.assertEqual(media.name, "media.mp4")
        self.assertEqual(called.call_args.args[0], [
            "yt-dlp", "--ignore-config", "--no-update", "--no-playlist", "--no-cache-dir",
            "--no-cookies", "--no-cookies-from-browser", "--proxy", "", "--socket-timeout", "15",
            "--retries", "1", "--fragment-retries", "1", "--extractor-retries", "1",
            "--no-plugin-dirs", "--no-exec", "--no-remote-components", "--js-runtimes", "node",
            "--use-extractors", "youtube", "--match-filters",
            f"duration <= {download.MAX_MEDIA_DURATION_SECONDS}",
            "--max-filesize", str(download.MAX_MEDIA_BYTES), "--no-write-subs", "--no-write-auto-subs",
            "-f", "bv*[height<=720]+ba/b[height<=720]", "--merge-output-format", "mp4", "-o",
            str(run_dir / "media.%(ext)s"), "--", "https://youtu.be/x",
        ])
        self.assertEqual(called.call_args.kwargs["timeout"], 1800)

    def test_aggregate_fragment_growth_terminates_and_cleans_owned_media_only(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "run"
            run_dir.mkdir()
            unrelated = run_dir / "metadata.json"
            unrelated.write_text("keep", encoding="utf-8")
            producer = Path(directory) / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import pathlib, sys, time
                root = pathlib.Path(sys.argv[1])
                (root / 'media.f137.webm.part').write_bytes(b'a' * 40)
                (root / 'media.f140.m4a.part').write_bytes(b'b' * 40)
                time.sleep(30)
            """), encoding="utf-8")

            with patch.object(download, "common_args", return_value=[sys.executable, str(producer), str(run_dir)]), \
                 self.assertRaisesRegex(RuntimeError, "aggregate 64-byte"):
                download.fetch_media(
                    "https://youtu.be/x", run_dir, _max_bytes=64, _poll_interval=0.01,
                )

            self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep")
            self.assertEqual([p.name for p in run_dir.iterdir()], ["metadata.json"])

    def test_budget_shutdown_kills_term_ignoring_child_before_cleanup(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run_dir = root / "run"
            run_dir.mkdir()
            producer = root / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import os, pathlib, signal, subprocess, sys, time
                root = pathlib.Path(sys.argv[1])
                if len(sys.argv) == 3:
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)
                    (root / 'child.pid').write_text(str(os.getpid()))
                    (root / 'child.ready').write_text('ready')
                    time.sleep(0.3)
                    (root / 'media.mp4').write_bytes(b'recreated')
                    time.sleep(30)
                else:
                    subprocess.Popen([sys.executable, __file__, str(root), 'child'])
                    while not (root / 'child.ready').exists():
                        time.sleep(0.005)
                    (root / 'media.webm.part').write_bytes(b'x' * 65)
                    time.sleep(30)
            """), encoding="utf-8")

            with patch.object(download, "common_args", return_value=[sys.executable, str(producer), str(run_dir)]), \
                 self.assertRaisesRegex(RuntimeError, "aggregate 64-byte"):
                download.fetch_media(
                    "https://youtu.be/x", run_dir, _max_bytes=64, _poll_interval=0.01,
                )

            child_pid = int((run_dir / "child.pid").read_text())
            time.sleep(0.5)
            try:
                child_state = Path(f"/proc/{child_pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
            except FileNotFoundError:
                child_state = "gone"
            self.assertIn(child_state, {"gone", "Z", "X"})
            self.assertFalse((run_dir / "media.mp4").exists())

    def test_nonzero_leader_exit_quiesces_group_before_return(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "run"
            run_dir.mkdir()
            producer = Path(directory) / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import os, pathlib, signal, subprocess, sys, time
                root = pathlib.Path(sys.argv[1])
                if len(sys.argv) == 3:
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)
                    (root / 'child.pid').write_text(str(os.getpid()))
                    (root / 'child.ready').write_text('ready')
                    time.sleep(0.3)
                    (root / 'media.mp4').write_bytes(b'recreated')
                    time.sleep(30)
                else:
                    subprocess.Popen([sys.executable, __file__, str(root), 'child'])
                    while not (root / 'child.ready').exists():
                        time.sleep(0.005)
                    (root / 'media.webm.part').write_bytes(b'partial')
                    print('leader stdout')
                    print('leader stderr', file=sys.stderr)
                    raise SystemExit(7)
            """), encoding="utf-8")

            result = download.run_media_download(
                [sys.executable, str(producer), str(run_dir)], run_dir,
                timeout=5, max_bytes=64, poll_interval=0.01,
            )
            self.assertEqual(result.returncode, 7)
            self.assertEqual(result.stdout.strip(), "leader stdout")
            self.assertEqual(result.stderr.strip(), "leader stderr")
            download._cleanup_owned_media(run_dir)

            child_pid = int((run_dir / "child.pid").read_text())
            time.sleep(0.5)
            try:
                child_state = Path(f"/proc/{child_pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
            except FileNotFoundError:
                child_state = "gone"
            self.assertIn(child_state, {"gone", "Z", "X"})
            self.assertFalse((run_dir / "media.mp4").exists())

    def test_zero_leader_exit_quiesces_group_before_return(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "run"
            run_dir.mkdir()
            producer = Path(directory) / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import os, pathlib, signal, subprocess, sys, time
                root = pathlib.Path(sys.argv[1])
                if len(sys.argv) == 3:
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)
                    (root / 'child.pid').write_text(str(os.getpid()))
                    (root / 'child.ready').write_text('ready')
                    time.sleep(0.3)
                    (root / 'media.mp4').write_bytes(b'recreated')
                    time.sleep(30)
                else:
                    subprocess.Popen([sys.executable, __file__, str(root), 'child'])
                    while not (root / 'child.ready').exists():
                        time.sleep(0.005)
                    (root / 'media.mp4').write_bytes(b'complete')
                    print('leader stdout')
                    print('leader stderr', file=sys.stderr)
            """), encoding="utf-8")

            result = download.run_media_download(
                [sys.executable, str(producer), str(run_dir)], run_dir,
                timeout=5, max_bytes=64, poll_interval=0.01,
            )
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stdout.strip(), "leader stdout")
            self.assertEqual(result.stderr.strip(), "leader stderr")
            self.assertTrue((run_dir / "media.mp4").is_file())
            download._cleanup_owned_media(run_dir)

            child_pid = int((run_dir / "child.pid").read_text())
            time.sleep(0.5)
            try:
                child_state = Path(f"/proc/{child_pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
            except FileNotFoundError:
                child_state = "gone"
            self.assertIn(child_state, {"gone", "Z", "X"})
            self.assertFalse((run_dir / "media.mp4").exists())

    def test_post_quiescence_aggregate_overrun_cleans_owned_media_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            producer = root / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import pathlib, signal, subprocess, sys, time
                root = pathlib.Path(sys.argv[1])
                if sys.argv[2] == 'child':
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)
                    (root / 'child.ready').write_text('ready')
                    time.sleep(0.3)
                    (root / 'media.extra.part').write_bytes(b'b' * 40)
                    time.sleep(30)
                else:
                    subprocess.Popen([sys.executable, __file__, str(root), 'child'])
                    while not (root / 'child.ready').exists():
                        time.sleep(0.005)
                    (root / 'media.mp4').write_bytes(b'a' * 40)
                    raise SystemExit(int(sys.argv[2]))
            """), encoding="utf-8")

            for leader_status in (0, 7):
                with self.subTest(leader_status=leader_status):
                    run_dir = root / f"run-{leader_status}"
                    run_dir.mkdir()
                    unrelated = run_dir / "metadata.json"
                    unrelated.write_text("keep", encoding="utf-8")
                    command = [sys.executable, str(producer), str(run_dir), str(leader_status)]
                    with patch.object(download, "common_args", return_value=command), \
                         self.assertRaisesRegex(RuntimeError, "aggregate 64-byte"):
                        download.fetch_media(
                            "https://youtu.be/x", run_dir, _max_bytes=64, _poll_interval=0.01,
                        )

                    self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep")
                    self.assertFalse((run_dir / "media.mp4").exists())
                    self.assertFalse((run_dir / "media.extra.part").exists())

    def test_nonzero_download_exit_cleans_media_partials_only(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "run"
            run_dir.mkdir()
            unrelated = run_dir / "caption.en.vtt"
            unrelated.write_text("keep", encoding="utf-8")
            producer = Path(directory) / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import pathlib, sys
                root = pathlib.Path(sys.argv[1])
                (root / 'media.webm.part').write_bytes(b'partial')
                print('fixture failed', file=sys.stderr)
                raise SystemExit(7)
            """), encoding="utf-8")

            with patch.object(download, "common_args", return_value=[sys.executable, str(producer), str(run_dir)]), \
                 self.assertRaisesRegex(RuntimeError, "fixture failed"):
                download.fetch_media(
                    "https://youtu.be/x", run_dir, _max_bytes=64, _poll_interval=0.01,
                )

            self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep")
            self.assertFalse((run_dir / "media.webm.part").exists())

    def test_monitored_download_timeout_preserves_runtime_semantics_and_cleans(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "run"
            run_dir.mkdir()
            producer = Path(directory) / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import pathlib, sys, time
                pathlib.Path(sys.argv[1], 'media.mp4.part').write_bytes(b'partial')
                time.sleep(30)
            """), encoding="utf-8")
            cmd = [sys.executable, str(producer), str(run_dir)]

            with self.assertRaisesRegex(RuntimeError, rf"^{sys.executable} timed out after 0.02s"):
                download.run_media_download(
                    cmd, run_dir, timeout=0.02, max_bytes=64, poll_interval=0.005,
                )

            self.assertEqual(list(run_dir.iterdir()), [])

    def test_bounded_monitored_download_output_remains(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory) / "run"
            run_dir.mkdir()
            producer = Path(directory) / "producer.py"
            producer.write_text(textwrap.dedent("""\
                import os, pathlib, sys
                proxies = {'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'}
                leaked = any(key.lower() in proxies for key in os.environ)
                pathlib.Path(sys.argv[1], 'media.mp4').write_bytes(b'leaked' if leaked else b'bounded')
            """), encoding="utf-8")

            with patch.dict(os.environ, {"HTTPS_PROXY": "secret", "OTHER": "kept"}, clear=True), \
                 patch.object(download, "common_args", return_value=[sys.executable, str(producer), str(run_dir)]):
                media = download.fetch_media(
                    "https://youtu.be/x", run_dir, _max_bytes=64, _poll_interval=0.01,
                )

            self.assertEqual(media.read_bytes(), b"bounded")

    def test_oversized_media_is_removed_without_touching_other_files(self):
        with tempfile.TemporaryDirectory() as directory:
            run_dir = Path(directory)
            unrelated = run_dir / "keep.txt"
            unrelated.write_text("keep", encoding="utf-8")

            def downloaded(_cmd, _run_dir, **_kwargs):
                media = run_dir / "media.mp4"
                with media.open("wb") as output:
                    output.truncate(download.MAX_MEDIA_BYTES + 1)
                return argparse.Namespace(returncode=0, stdout="", stderr="")

            with patch.object(download, "run_media_download", side_effect=downloaded), \
                 self.assertRaisesRegex(RuntimeError, "2 GiB"):
                download.fetch_media("https://youtu.be/x", run_dir)

            self.assertFalse((run_dir / "media.mp4").exists())
            self.assertEqual(unrelated.read_text(encoding="utf-8"), "keep")

    def test_known_overlong_media_is_rejected_before_download(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(download, "run") as called:
            with self.assertRaisesRegex(RuntimeError, "4-hour"):
                download.fetch_media(
                    "https://youtu.be/x", Path(directory),
                    duration=download.MAX_MEDIA_DURATION_SECONDS + 1,
                )
        called.assert_not_called()


class FrameTests(unittest.TestCase):
    def test_keyframe_focus_falls_back_to_first_decoded_frame_in_range(self):
        with tempfile.TemporaryDirectory() as directory:
            out_dir = Path(directory) / "frames"
            commands = []

            def ffmpeg(cmd, **_kwargs):
                commands.append(cmd)
                if "eq(pict_type\\,I)" in cmd[cmd.index("-vf") + 1]:
                    return argparse.Namespace(returncode=0, stdout="", stderr="")
                output = Path(cmd[-1].replace("%04d", "0001"))
                output.write_bytes(b"decoded frame")
                return argparse.Namespace(returncode=0, stdout="", stderr="pts_time:0.000000")

            with patch.object(frames, "probe", return_value={
                    "duration_seconds": 60.0, "width": 640, "height": 360, "has_video": True,
                 }), patch.object(frames, "run", side_effect=ffmpeg):
                found, meta = frames.extract(
                    Path(directory) / "video.mp4", out_dir, strategy="keyframe",
                    max_frames=3, start=20.0, end=21.0,
                )

        self.assertEqual(len(commands), 2)
        self.assertIn("eq(n\\,0)", commands[1][commands[1].index("-vf") + 1])
        self.assertEqual(commands[1][commands[1].index("-frames:v") + 1], "3")
        self.assertEqual(found[0]["timestamp_seconds"], 20.0)
        self.assertEqual(found[0]["reason"], "keyframe-fallback")
        self.assertEqual(Path(found[0]["path"]).parent, out_dir)
        self.assertEqual(meta["fallback"], "first-decoded-frame")

    def test_uniform_focus_falls_back_to_first_decoded_frame_in_range(self):
        with tempfile.TemporaryDirectory() as directory:
            out_dir = Path(directory) / "frames"
            commands = []

            def ffmpeg(cmd, **_kwargs):
                commands.append(cmd)
                if "fps=" in cmd[cmd.index("-vf") + 1]:
                    return argparse.Namespace(returncode=0, stdout="", stderr="")
                output = Path(cmd[-1].replace("%04d", "0001"))
                output.write_bytes(b"decoded frame")
                return argparse.Namespace(returncode=0, stdout="", stderr="pts_time:0.000000")

            with patch.object(frames, "probe", return_value={
                    "duration_seconds": 60.0, "width": 640, "height": 360, "has_video": True,
                 }), patch.object(frames, "run", side_effect=ffmpeg):
                found, meta = frames.extract(
                    Path(directory) / "video.mp4", out_dir, strategy="uniform",
                    max_frames=2, start=20.0, end=20.01,
                )

        self.assertEqual(len(commands), 2)
        self.assertIn("eq(n\\,0)", commands[1][commands[1].index("-vf") + 1])
        self.assertEqual(commands[1][commands[1].index("-frames:v") + 1], "2")
        self.assertEqual(found[0]["timestamp_seconds"], 20.0)
        self.assertEqual(found[0]["reason"], "uniform-fallback")
        self.assertEqual(meta["fallback"], "first-decoded-frame")


class TranscriptTests(unittest.TestCase):
    def test_vtt_parser(self):
        value = "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<b>Hello &amp; hi</b>\n\n00:02.500 --> 00:03.000\nNext\n"
        self.assertEqual(transcript.parse_vtt(value), [{"start": 1.0, "end": 2.5, "text": "Hello & hi"}, {"start": 2.5, "end": 3.0, "text": "Next"}])

    def test_whisper_normalization(self):
        value = {"segments": [{"start": 0, "end": 1.23456, "text": " hi "}, {"bad": True}]}
        self.assertEqual(local_whisper.normalize(value), [{"start": 0.0, "end": 1.235, "text": "hi"}])

    def test_whisper_rejects_unsupported_model_before_cli(self):
        with resolved_temporary_directory() as directory, patch.object(local_whisper, "run") as called:
            with self.assertRaisesRegex(ValueError, "unsupported local Whisper model"):
                local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model="custom")
        called.assert_not_called()

    def test_whisper_rejects_missing_checkpoint_before_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(local_whisper, "run") as called:
            with self.assertRaisesRegex(RuntimeError, "not cached"):
                local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model="base")
        called.assert_not_called()

    def test_whisper_rejects_symlink_above_home_before_hash_or_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(
                 local_whisper,
                 "file_sha256",
                 return_value=local_whisper.MODEL_CHECKPOINTS["base"][1],
             ) as hashed, \
             patch.object(local_whisper, "run") as called:
            called.return_value.returncode = 1
            called.return_value.stderr = "stop after validation"
            root = Path(directory)
            real_home_root = root / "home"
            real_home = real_home_root / "liornisimov"
            checkpoint = real_home / ".cache/whisper/base.pt"
            checkpoint.parent.mkdir(parents=True)
            checkpoint.write_bytes(b"checkpoint behind an ancestor symlink")
            home_alias = root / "home-alias"
            home_alias.symlink_to(real_home_root, target_is_directory=True)
            lexical_home = home_alias / "liornisimov"

            with patch.object(local_whisper.Path, "home", return_value=lexical_home), \
                 self.assertRaisesRegex(RuntimeError, "non-symlink directory"):
                local_whisper.transcribe(root / "media.mp4", root, model="base")

        hashed.assert_not_called()
        called.assert_not_called()

    def test_whisper_rejects_symlinked_checkpoint_before_hash_or_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(
                 local_whisper,
                 "file_sha256",
                 return_value=local_whisper.MODEL_CHECKPOINTS["base"][1],
             ) as hashed, \
             patch.object(local_whisper, "run") as called:
            cache = Path(directory) / ".cache/whisper"
            cache.mkdir(parents=True)
            external = Path(directory) / "external-base.pt"
            external.write_bytes(b"external checkpoint")
            (cache / "base.pt").symlink_to(external)
            with self.assertRaisesRegex(RuntimeError, "non-symlink regular file"):
                local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model="base")
        hashed.assert_not_called()
        called.assert_not_called()

    def test_whisper_rejects_non_regular_checkpoint_before_hash_or_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(local_whisper, "file_sha256") as hashed, \
             patch.object(local_whisper, "run") as called:
            checkpoint = Path(directory) / ".cache/whisper/base.pt"
            checkpoint.mkdir(parents=True)
            with self.assertRaisesRegex(RuntimeError, "non-symlink regular file"):
                local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model="base")
        hashed.assert_not_called()
        called.assert_not_called()

    def test_whisper_rejects_symlinked_whisper_directory_before_hash_or_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(local_whisper, "file_sha256") as hashed, \
             patch.object(local_whisper, "run") as called:
            home = Path(directory)
            external = home / "external-whisper"
            external.mkdir()
            (external / "base.pt").write_bytes(b"external checkpoint")
            (home / ".cache").mkdir()
            (home / ".cache/whisper").symlink_to(external, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "non-symlink directory"):
                local_whisper.transcribe(home / "media.mp4", home, model="base")
        hashed.assert_not_called()
        called.assert_not_called()

    def test_whisper_rejects_symlinked_cache_directory_before_hash_or_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(local_whisper, "file_sha256") as hashed, \
             patch.object(local_whisper, "run") as called:
            home = Path(directory)
            external = home / "external-cache"
            (external / "whisper").mkdir(parents=True)
            (external / "whisper/base.pt").write_bytes(b"external checkpoint")
            (home / ".cache").symlink_to(external, target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError, "non-symlink directory"):
                local_whisper.transcribe(home / "media.mp4", home, model="base")
        hashed.assert_not_called()
        called.assert_not_called()

    def test_whisper_rejects_bad_checkpoint_hash_before_cli(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(local_whisper, "run") as called:
            cache = Path(directory) / ".cache/whisper"
            cache.mkdir(parents=True)
            (cache / "base.pt").write_bytes(b"not the official checkpoint")
            with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
                local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model="base")
        called.assert_not_called()

    def test_whisper_aliases_pass_absolute_verified_checkpoint_to_cli(self):
        aliases = {
            "large": ("large-v3.pt", "e5b1a55b89c1367dacf97e3e19bfd829a01529dbfdeefa8caeb59b3f1b81dadb"),
            "turbo": ("large-v3-turbo.pt", "aff26ae408abcba5fbf8813c21e62b0941638c5f6eebfb145be0c9839262a19a"),
            "large-v3-turbo": ("large-v3-turbo.pt", "aff26ae408abcba5fbf8813c21e62b0941638c5f6eebfb145be0c9839262a19a"),
        }
        with resolved_temporary_directory() as directory, patch.object(local_whisper.Path, "home", return_value=Path(directory)):
            cache = Path(directory) / ".cache/whisper"
            cache.mkdir(parents=True)
            for model, (filename, expected) in aliases.items():
                checkpoint = cache / filename
                checkpoint.write_bytes(model.encode())
                with patch.object(local_whisper, "file_sha256", return_value=expected) as hashed, \
                     patch.object(local_whisper, "run") as called:
                    called.return_value.returncode = 1
                    called.return_value.stderr = "stop after validation"
                    with self.assertRaisesRegex(RuntimeError, "CLI failed"):
                        local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model=model)
                hashed.assert_called_once_with(checkpoint)
                cmd = called.call_args.args[0]
                self.assertEqual(cmd, [
                    "whisper", str(Path(directory) / "media.mp4"),
                    "--model", str(checkpoint.resolve()),
                    "--device", "cpu", "--fp16", "False",
                    "--output_dir", str(Path(directory) / "whisper"),
                    "--output_format", "json", "--verbose", "False",
                ])

    def test_whisper_success_without_json_is_clear_runtime_error(self):
        with resolved_temporary_directory() as directory, \
             patch.object(local_whisper.Path, "home", return_value=Path(directory)), \
             patch.object(local_whisper, "file_sha256", return_value=local_whisper.MODEL_CHECKPOINTS["base"][1]), \
             patch.object(local_whisper, "run") as called:
            cache = Path(directory) / ".cache/whisper"
            cache.mkdir(parents=True)
            (cache / "base.pt").write_bytes(b"fixture")
            called.return_value.returncode = 0
            with self.assertRaisesRegex(RuntimeError, "did not produce JSON output"):
                local_whisper.transcribe(Path(directory) / "media.mp4", Path(directory), model="base")


class RuntimeTests(unittest.TestCase):
    @staticmethod
    def _running(pid: int) -> bool:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        proc_stat = Path(f"/proc/{pid}/stat")
        if proc_stat.is_file():
            try:
                return proc_stat.read_text(encoding="ascii").rsplit(")", 1)[1].split()[0] not in {"Z", "X"}
            except (OSError, IndexError):
                pass
        return True

    def _run_descendant_case(self, leader_exit: int | None) -> subprocess.CompletedProcess[str] | None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = root / "tree.py"
            script.write_text(textwrap.dedent("""
                import os, signal, subprocess, sys, time
                from pathlib import Path

                root = Path(sys.argv[1])
                if sys.argv[2] == "child":
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)
                    (root / "child.pid").write_text(str(os.getpid()))
                    (root / "child.ready").write_text("ready")
                    time.sleep(0.8)
                    (root / "late-output").write_text("survived")
                else:
                    subprocess.Popen([sys.executable, __file__, str(root), "child"])
                    while not (root / "child.ready").exists():
                        time.sleep(0.005)
                    if sys.argv[2] == "timeout":
                        time.sleep(30)
                    raise SystemExit(int(sys.argv[2]))
            """), encoding="utf-8")
            mode = "timeout" if leader_exit is None else str(leader_exit)
            result = None
            try:
                if leader_exit is None:
                    with self.assertRaisesRegex(RuntimeError, "timed out after 0.15s"):
                        runtime.run([sys.executable, str(script), str(root), mode], timeout=0.15)
                else:
                    result = runtime.run([sys.executable, str(script), str(root), mode], timeout=5)
                    self.assertEqual(result.returncode, leader_exit)
                pid = int((root / "child.pid").read_text())
                time.sleep(0.7)
                self.assertFalse(self._running(pid), "runtime descendant survived leader cleanup")
                self.assertFalse((root / "late-output").exists(), "runtime descendant wrote after leader cleanup")
                return result
            finally:
                pid_file = root / "child.pid"
                if pid_file.exists():
                    pid = int(pid_file.read_text())
                    if self._running(pid):
                        try:
                            os.kill(pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass

    def test_runtime_timeout_terminates_term_ignoring_descendant(self):
        self._run_descendant_case(None)

    def test_runtime_success_cannot_orphan_descendant(self):
        self._run_descendant_case(0)

    def test_runtime_nonzero_exit_cannot_orphan_descendant(self):
        self._run_descendant_case(7)

    def test_runtime_preserves_captured_text_and_nonzero_status(self):
        result = runtime.run([
            sys.executable, "-c",
            "import os; os.write(1, b'out\\xff'); os.write(2, b'err\\xfe'); raise SystemExit(3)",
        ])
        self.assertEqual((result.returncode, result.stdout, result.stderr), (3, "out�", "err�"))


class ControlsTests(unittest.TestCase):
    @staticmethod
    def args(source, output_dir, **overrides):
        values = {"source": source, "output_dir": Path(output_dir), "language": "auto",
                  "model": "base", "strategy": "scene", "max_frames": 10,
                  "resolution": 320, "start": None, "end": None, "transcript_only": False}
        values.update(overrides)
        return argparse.Namespace(**values)

    def test_range_and_cap(self):
        self.assertEqual(frames.parse_time("1:02.5"), 62.5)
        for args in ((0, None, None), (101, None, None), (5, 4.0, 3.0)):
            with self.assertRaises(ValueError): frames.validate(*args)

    def test_report_is_deterministic(self):
        status = {"status": "COMPLETE", "run_dir": "/tmp/e", "source_kind": "local", "transcript": {"state": "available"}, "frames": {"count": 2}, "message": "ok"}
        self.assertEqual(watch.report_text(status), watch.report_text(dict(status)))
        self.assertEqual(watch.report_text(status), "watch: COMPLETE\nbundle: /tmp/e\nsource: local\ntranscript: available\nframes: 2\nmessage: ok\n")

    def test_runtime_strips_proxy_environment_for_ytdlp(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "yt-dlp"
            executable.write_text("#!/bin/sh\nprintf '%s|%s' \"${HTTPS_PROXY-unset}\" \"$OTHER\"\n")
            executable.chmod(0o700)
            with patch.dict(os.environ, {"HTTPS_PROXY": "secret", "OTHER": "kept"}, clear=True):
                result = runtime.run([str(executable), "--version"])
        self.assertEqual(result.stdout, "unset|kept")

    def test_blocked_execute_writes_machine_distinct_evidence(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(
                 watch, "metadata",
                 side_effect=download.AcquisitionError.from_ytdlp("Sign in to confirm you are not a bot"),
             ):
            args = self.args("https://youtu.be/x", directory)
            status, code = watch.execute(args)
            self.assertEqual(code, watch.EXIT_BLOCKED)
            self.assertEqual(code, 4)
            self.assertEqual(status["status"], "BLOCKED")
            bundle = Path(status["run_dir"])
            self.assertEqual(json.loads((bundle / "status.json").read_text())["status"], "BLOCKED")
            self.assertTrue((bundle / "metadata.json").is_file())
            self.assertIn("Provide an existing local video file", (bundle / "report.txt").read_text())

    def test_execute_passes_the_fallback_client_to_media_and_records_it(self):
        for raw, expected in (({"title": "t", "duration": 10, download.CLIENT_KEY: "web_embedded"}, "web_embedded"),
                              ({"title": "t", "duration": 10}, None)):
            with self.subTest(expected=expected), tempfile.TemporaryDirectory() as directory, \
                 patch.object(watch, "metadata", return_value=raw), \
                 patch.object(watch, "fetch_media", side_effect=download.AcquisitionError("connection reset")) as media:
                status, _ = watch.execute(self.args("https://youtu.be/x", directory))
                self.assertEqual(media.call_args.kwargs["client"], expected)
                written = json.loads((Path(status["run_dir"]) / "metadata.json").read_text())
                self.assertEqual(written.get("player_client"), expected)

    def test_untyped_blocked_text_is_not_acquisition_provenance(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(watch, "metadata", side_effect=RuntimeError("HTTP Error 403: Forbidden")):
            status, code = watch.execute(self.args("https://youtu.be/x", directory))
        self.assertEqual((status["status"], code), ("FAILED", watch.EXIT_FAILED))

    def test_caption_path_with_sign_in_does_not_latch_blocked(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "sign in" / "output"
            output.mkdir(parents=True)
            with patch.object(watch, "metadata", return_value={
                     "title": "Example", "subtitles": {"en": [{}]},
                 }), \
                 patch.object(
                     watch, "fetch_caption",
                     side_effect=lambda _url, _info, run_dir, _language: (
                         run_dir / "missing-caption.vtt", {"kind": "manual", "language": "en"},
                     ),
                 ), \
                 patch.object(watch, "fetch_media", side_effect=download.AcquisitionError("connection reset")):
                status, code = watch.execute(self.args("https://youtu.be/x", output))

        self.assertEqual((status["status"], code), ("FAILED", watch.EXIT_FAILED))
        self.assertIn("sign in", status["errors"][0])
        self.assertEqual(status["errors"][-1], "connection reset")

    def test_general_failure_without_evidence_exits_one(self):
        for message in (
            "connection reset",
            "Requested format is not available",
            "No supported JavaScript runtime could be found",
        ):
            with self.subTest(message=message), tempfile.TemporaryDirectory() as directory, \
                 patch.object(watch, "metadata", side_effect=download.AcquisitionError.from_ytdlp(message)):
                status, code = watch.execute(self.args("https://youtu.be/x", directory))
                persisted = json.loads((Path(status["run_dir"]) / "status.json").read_text())
            self.assertEqual((status["status"], code), ("FAILED", watch.EXIT_FAILED))
            self.assertEqual((persisted["status"], persisted["message"]), ("FAILED", message))
            self.assertEqual(status["frames"]["state"], "error")

    def test_local_decoder_unavailable_is_failed_not_youtube_blocked(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "video.mp4"
            source.write_bytes(b"video")
            with patch.object(watch, "transcribe", side_effect=RuntimeError("decoder unavailable")), \
                 patch.object(watch, "extract", side_effect=RuntimeError("decoder unavailable")):
                status, code = watch.execute(self.args(str(source), directory))
        self.assertEqual((status["status"], code), ("FAILED", watch.EXIT_FAILED))
        self.assertEqual(status["frames"], {"state": "error", "count": 0})
        self.assertNotIn("Anonymous YouTube", status["message"])

    def test_youtube_decoder_unavailable_is_failed_not_acquisition_blocked(self):
        with tempfile.TemporaryDirectory() as directory:
            media = Path(directory) / "media.mp4"
            media.write_bytes(b"video")
            with patch.object(watch, "metadata", return_value={"title": "Example", "duration": 60}), \
                 patch.object(watch, "fetch_caption", return_value=(None, None)), \
                 patch.object(watch, "fetch_media", return_value=media), \
                 patch.object(watch, "transcribe", side_effect=RuntimeError("decoder unavailable")), \
                 patch.object(watch, "extract", side_effect=RuntimeError("decoder unavailable")):
                status, code = watch.execute(self.args("https://youtu.be/x", directory))
        self.assertEqual((status["status"], code), ("FAILED", watch.EXIT_FAILED))
        self.assertEqual(status["frames"], {"state": "error", "count": 0})

    def test_blocked_caption_then_generic_media_failure_remains_blocked(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(watch, "metadata", return_value={
                 "title": "Example", "subtitles": {"en": [{}]},
             }), \
             patch.object(
                 watch, "fetch_caption",
                 side_effect=download.AcquisitionError.from_ytdlp("HTTP Error 403: Forbidden"),
             ), \
             patch.object(watch, "fetch_media", side_effect=download.AcquisitionError("connection reset")):
            status, code = watch.execute(self.args("https://youtu.be/x", directory))

        self.assertEqual((status["status"], code), ("BLOCKED", watch.EXIT_BLOCKED))
        self.assertEqual(status["errors"], ["HTTP Error 403: Forbidden", "connection reset"])

    def test_blocked_caption_then_acquired_media_processing_failure_is_failed(self):
        with tempfile.TemporaryDirectory() as directory:
            media = Path(directory) / "download.mp4"
            media.write_bytes(b"video")
            with patch.object(watch, "metadata", return_value={
                     "title": "Example", "subtitles": {"en": [{}]},
                 }), \
                 patch.object(
                     watch, "fetch_caption",
                     side_effect=download.AcquisitionError.from_ytdlp("HTTP Error 403: Forbidden"),
                 ), \
                 patch.object(watch, "fetch_media", return_value=media), \
                 patch.object(watch, "transcribe", side_effect=RuntimeError("decoder unavailable")), \
                 patch.object(watch, "extract", side_effect=RuntimeError("decoder unavailable")):
                status, code = watch.execute(self.args("https://youtu.be/x", directory))

        self.assertEqual((status["status"], code), ("FAILED", watch.EXIT_FAILED))
        self.assertEqual(status["frames"], {"state": "error", "count": 0})
        self.assertEqual(status["errors"], [
            "HTTP Error 403: Forbidden", "decoder unavailable", "decoder unavailable",
        ])

    def test_explicit_media_block_without_evidence_remains_blocked(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(watch, "metadata", return_value={"title": "Example"}), \
             patch.object(watch, "fetch_caption", return_value=(None, None)), \
             patch.object(
                 watch, "fetch_media",
                 side_effect=download.AcquisitionError.from_ytdlp("HTTP Error 403: Forbidden"),
             ):
            status, code = watch.execute(self.args("https://youtu.be/x", directory))

        self.assertEqual((status["status"], code), ("BLOCKED", watch.EXIT_BLOCKED))
        self.assertEqual(status["frames"], {"state": "blocked", "count": 0})

    def test_ordinary_caption_failure_does_not_override_transcription(self):
        cues = [{"start": 0.0, "end": 1.0, "text": "Local transcript"}]
        with tempfile.TemporaryDirectory() as directory:
            media = Path(directory) / "download.mp4"
            media.write_bytes(b"video")
            with patch.object(watch, "metadata", return_value={
                     "title": "Example", "subtitles": {"en": [{}]},
                 }), \
                 patch.object(watch, "fetch_caption", side_effect=download.AcquisitionError("caption connection reset")), \
                 patch.object(watch, "fetch_media", return_value=media), \
                 patch.object(watch, "transcribe", return_value=cues), \
                 patch.object(watch, "extract", return_value=([], {"strategy": "scene"})):
                status, code = watch.execute(self.args("https://youtu.be/x", directory))

        self.assertEqual((status["status"], code), ("PARTIAL", 0))
        self.assertEqual(status["transcript"]["state"], "available")
        self.assertEqual(status["errors"], ["caption connection reset"])

    def test_transcript_only_blocked_caption_can_fall_back_to_transcription(self):
        cues = [{"start": 0.0, "end": 1.0, "text": "Local transcript"}]
        with tempfile.TemporaryDirectory() as directory:
            media = Path(directory) / "download.mp4"
            media.write_bytes(b"video")
            with patch.object(watch, "metadata", return_value={
                     "title": "Example", "subtitles": {"en": [{}]},
                 }), \
                 patch.object(
                     watch, "fetch_caption",
                     side_effect=download.AcquisitionError.from_ytdlp("HTTP Error 403: Forbidden"),
                 ), \
                 patch.object(watch, "fetch_media", return_value=media), \
                 patch.object(watch, "transcribe", return_value=cues), \
                 patch.object(watch, "extract") as extract:
                status, code = watch.execute(
                    self.args("https://youtu.be/x", directory, transcript_only=True)
                )

        self.assertEqual((status["status"], code), ("PARTIAL", 0))
        self.assertEqual(status["frames"], {"state": "skipped", "count": 0})
        self.assertIn("HTTP Error 403: Forbidden", status["errors"])
        extract.assert_not_called()

    def test_partial_with_frames_exits_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "video.mp4"
            source.write_bytes(b"video")
            frame = {"index": 0, "timestamp_seconds": 2.5, "path": "frame.jpg", "reason": "scene"}
            with patch.object(watch, "transcribe", side_effect=RuntimeError("whisper failed")), \
                 patch.object(watch, "extract", return_value=([frame], {"strategy": "scene"})):
                status, code = watch.execute(self.args(str(source), directory))
        self.assertEqual((status["status"], code), ("PARTIAL", 0))
        self.assertEqual(status["frames"], {"state": "available", "count": 1})

    def test_existing_relative_colon_filename_uses_local_branch(self):
        cues = [{"start": 0.0, "end": 1.0, "text": "Local transcript"}]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "video:clip.mp4"
            source.write_bytes(b"video")
            previous_cwd = Path.cwd()
            try:
                os.chdir(root)
                with patch.object(watch, "metadata") as metadata, \
                     patch.object(watch, "transcribe", return_value=cues) as transcribe_media, \
                     patch.object(watch, "extract") as extract:
                    status, code = watch.execute(
                        self.args(source.name, root / "output", transcript_only=True)
                    )
            finally:
                os.chdir(previous_cwd)
        self.assertEqual((status["source_kind"], status["status"], code), ("local", "COMPLETE", 0))
        self.assertEqual(status["metadata"]["local_path"], str(source.resolve()))
        metadata.assert_not_called()
        transcribe_media.assert_called_once_with(source.resolve(), Path(status["run_dir"]), model="base", language=None)
        extract.assert_not_called()

    def test_nonexistent_scheme_like_inputs_are_rejected_before_network(self):
        with tempfile.TemporaryDirectory() as directory:
            for source in ("video:missing.mp4", "http://youtube.com/x", "https://evil.example/x"):
                with self.subTest(source=source), patch.object(watch, "metadata") as metadata:
                    status, code = watch.execute(self.args(source, directory))
                self.assertEqual((status["source_kind"], status["status"], code), ("youtube", "FAILED", 1))
                self.assertIn("only anonymous HTTPS YouTube URLs are accepted", status["errors"])
                metadata.assert_not_called()

    def test_caption_is_preserved_when_media_is_blocked(self):
        def caption(_url, _info, run_dir, _language):
            path = run_dir / "caption.en.vtt"
            path.write_text("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n", encoding="utf-8")
            return path, {"kind": "manual", "language": "en"}

        with tempfile.TemporaryDirectory() as directory, \
             patch.object(watch, "metadata", return_value={"title": "Example"}), \
             patch.object(watch, "fetch_caption", side_effect=caption), \
             patch.object(
                 watch, "fetch_media",
                 side_effect=download.AcquisitionError.from_ytdlp("HTTP Error 403"),
             ):
            status, code = watch.execute(self.args("https://youtu.be/x", directory))
        self.assertEqual((status["status"], code), ("PARTIAL", 0))
        self.assertEqual(status["transcript"]["state"], "available")
        self.assertEqual(status["frames"]["state"], "blocked")
        self.assertIn("HTTP Error 403", status["errors"])

    def test_caption_provenance_preserves_source_and_track_kind(self):
        def caption(_url, _info, run_dir, _language):
            path = run_dir / "caption.en.vtt"
            path.write_text("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n", encoding="utf-8")
            return path, {"kind": "automatic", "language": "en"}

        with tempfile.TemporaryDirectory() as directory, \
             patch.object(watch, "metadata", return_value={"title": "Example"}), \
             patch.object(watch, "fetch_caption", side_effect=caption):
            status, code = watch.execute(self.args("https://youtu.be/x", directory, transcript_only=True))
            transcript_data = json.loads((Path(status["run_dir"]) / "transcript.json").read_text())
        self.assertEqual(code, 0)
        self.assertEqual(transcript_data["provenance"], {
            "kind": "youtube-caption", "track_kind": "automatic", "language": "en",
        })

    def test_transcript_only_native_caption_skips_media_and_frames(self):
        def caption(_url, _info, run_dir, _language):
            path = run_dir / "caption.en.vtt"
            path.write_text("WEBVTT\n\n00:00:03.000 --> 00:00:04.000\nHello\n", encoding="utf-8")
            return path, {"kind": "manual", "language": "en"}

        with tempfile.TemporaryDirectory() as directory, \
             patch.object(watch, "metadata", return_value={"title": "Example"}), \
             patch.object(watch, "fetch_caption", side_effect=caption), \
             patch.object(watch, "fetch_media") as fetch_media, \
             patch.object(watch, "extract") as extract:
            status, code = watch.execute(self.args("https://youtu.be/x", directory, transcript_only=True))
        self.assertEqual((status["status"], code), ("COMPLETE", 0))
        self.assertEqual(status["frames"], {"state": "skipped", "count": 0})
        fetch_media.assert_not_called()
        extract.assert_not_called()

    def test_transcript_only_without_captions_downloads_media_for_whisper(self):
        cues = [{"start": 0.0, "end": 1.0, "text": "Local transcript"}]
        with tempfile.TemporaryDirectory() as directory:
            media = Path(directory) / "download.mp4"
            media.write_bytes(b"video")
            with patch.object(watch, "metadata", return_value={"title": "Example"}), \
                 patch.object(watch, "fetch_caption", return_value=(None, None)), \
                 patch.object(watch, "fetch_media", return_value=media) as fetch_media, \
                 patch.object(watch, "transcribe", return_value=cues) as transcribe_media, \
                 patch.object(watch, "extract") as extract:
                status, code = watch.execute(self.args("https://youtu.be/x", directory, transcript_only=True))
        self.assertEqual((status["status"], code), ("COMPLETE", 0))
        self.assertEqual(status["frames"], {"state": "skipped", "count": 0})
        fetch_media.assert_called_once()
        transcribe_media.assert_called_once()
        extract.assert_not_called()

    def test_transcript_only_local_file_transcribes_without_frames(self):
        cues = [{"start": 0.0, "end": 1.0, "text": "Local transcript"}]
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "video.mp4"
            source.write_bytes(b"video")
            with patch.object(watch, "transcribe", return_value=cues) as transcribe_media, \
                 patch.object(watch, "extract") as extract:
                status, code = watch.execute(self.args(str(source), directory, transcript_only=True))
        self.assertEqual((status["status"], code), ("COMPLETE", 0))
        self.assertEqual(status["frames"], {"state": "skipped", "count": 0})
        transcribe_media.assert_called_once()
        extract.assert_not_called()

    def test_status_records_requested_and_observed_coverage(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "video.mp4"
            source.write_bytes(b"video")
            cues = [{"start": 2.0, "end": 3.0, "text": "First"},
                    {"start": 7.0, "end": 8.5, "text": "Last"}]
            frames_found = [
                {"index": 0, "timestamp_seconds": 2.25, "path": "a.jpg", "reason": "uniform"},
                {"index": 1, "timestamp_seconds": 7.75, "path": "b.jpg", "reason": "uniform"},
            ]
            with patch.object(watch, "transcribe", return_value=cues), \
                 patch.object(watch, "extract", return_value=(frames_found, {"strategy": "uniform"})):
                status, code = watch.execute(self.args(str(source), directory, start=2.0, end=9.0))
            persisted = json.loads((Path(status["run_dir"]) / "status.json").read_text())
        self.assertEqual(code, 0)
        self.assertEqual(persisted["coverage"], {
            "requested": {"start": 2.0, "end": 9.0},
            "transcript": {"first_cue": 2.0, "last_cue": 8.5},
            "frames": {"first_timestamp": 2.25, "last_timestamp": 7.75},
        })


if __name__ == "__main__": unittest.main()
