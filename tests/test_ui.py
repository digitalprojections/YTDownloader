import io
import json
import threading
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen
import tempfile
import unittest
from pathlib import Path

from downloader_ui.service import DownloadService, build_command, validate_request, error_summary
from downloader_ui.__main__ import create_server


class RequestTests(unittest.TestCase):
    def test_accepts_youtube_and_normalizes_audio(self):
        request = validate_request({"url": " https://youtu.be/example ", "mode": "audio", "quality": "1080", "output": "downloads"})
        self.assertEqual(request["quality"], "best")
        self.assertEqual(request["url"], "https://youtu.be/example")

    def test_rejects_spoofed_and_non_youtube_hosts(self):
        for url in ["file:///secret", "https://youtube.com.evil.org/a", "https://youtube.com@evil.org/a", "https://youtu.be/a\nb"]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                validate_request({"url": url})

    def test_rejects_invalid_quality_and_mode(self):
        for override in [{"quality": "999"}, {"mode": "shell"}, {"playlist": "yes"}]:
            with self.assertRaises(ValueError):
                validate_request({"url": "https://youtu.be/a", **override})

    def test_command_keeps_arguments_separate_and_uses_existing_python_app(self):
        command = build_command(validate_request({"url": "https://youtu.be/a", "output": "folder with spaces", "quality": "720"}))
        self.assertEqual(command[1:3], ["-m", "yt_dlp"])
        self.assertIn("bv*[height<=720]+ba/b[height<=720]", command)
        self.assertEqual(command[-2:], ["--", "https://youtu.be/a"])

    def test_subtitles_command_skips_media_and_converts_to_srt(self):
        request = validate_request({"url": "https://youtu.be/a", "mode": "subtitles", "language": "ja", "quality": "720"})
        command = build_command(request)
        self.assertEqual(request["quality"], "best")
        for flag in ["--skip-download", "--write-subs", "--write-auto-subs", "--convert-subs"]:
            self.assertIn(flag, command)
        self.assertEqual(command[command.index("--sub-langs") + 1], "ja")
        self.assertNotIn("--format", command)
        self.assertIn("after_video:UI_SUBS:%(requested_downloads)j", command)

    def test_subtitle_language_is_validated(self):
        for language in ["", "--exec", "en,ja", None]:
            with self.assertRaises(ValueError):
                validate_request({"url": "https://youtu.be/a", "mode": "subtitles", "language": language})

    def test_network_errors_have_a_readable_summary(self):
        self.assertIn("Check your connection", error_summary("ERROR: Unable to download API page: Failed to establish connection"))
        self.assertLessEqual(len(error_summary("x" * 500)), 240)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.service = DownloadService(Path(self.temp.name))

    def tearDown(self):
        self.temp.cleanup()

    def test_settings_round_trip(self):
        self.service.save_settings({"output": self.temp.name, "quality": "720", "mode": "video", "playlist": False})
        self.assertEqual(DownloadService(Path(self.temp.name)).snapshot()["settings"]["quality"], "720")

    def test_progress_handles_unknown_total(self):
        job = {"progress": 0, "logs": [], "files": []}
        self.service.consume(job, 'UI_PROGRESS:{"downloaded_bytes": 100, "total_bytes": null, "speed": null, "eta": null}')
        self.assertIsNone(job["progress"])

    def test_progress_is_bounded_and_logs_are_bounded(self):
        job = {"progress": 0, "logs": [], "files": []}
        self.service.consume(job, 'UI_PROGRESS:{"downloaded_bytes": 200, "total_bytes": 100, "info_dict": {"title": "A video"}}')
        self.assertEqual(job["progress"], 100)
        self.assertEqual(job["title"], "A video")
        for i in range(150):
            self.service.consume(job, str(i))
        self.assertEqual(len(job["logs"]), 80)

    def test_missing_job_cannot_be_cancelled(self):
        with self.assertRaises(ValueError):
            self.service.cancel("missing")

    def test_second_download_cannot_replace_running_process(self):
        self.service.jobs = [{"id": "active", "state": "running"}]
        with patch.object(self.service, "health", return_value={"engine": True, "ffmpeg": True}), self.assertRaisesRegex(ValueError, "already running"):
            self.service.start({"url": "https://youtu.be/a"})

    def test_corrupt_settings_recover_to_defaults(self):
        (Path(self.temp.name) / "settings.json").write_text("bad json")
        self.assertEqual(DownloadService(Path(self.temp.name)).snapshot()["settings"]["mode"], "video")


class LifecycleTests(unittest.TestCase):
    def test_success_requires_an_existing_delivered_file(self):
        with tempfile.TemporaryDirectory() as folder:
            service = DownloadService(Path(folder))
            target = Path(folder) / "video.mkv"
            target.write_bytes(b"test fixture")
            job = {"id": "test", "request": validate_request({"url": "https://youtu.be/a", "output": folder}), "state": "running", "logs": [], "files": []}
            service.jobs = [job]
            process = type("FakeProcess", (), {"stdout": io.StringIO('UI_FILE:' + json.dumps(str(target)) + '\n'), "wait": lambda self: 0})()
            with patch("downloader_ui.service.subprocess.Popen", return_value=process):
                service._run(job)
            self.assertEqual(job["state"], "completed")
            self.assertEqual(job["files"], [str(target)])

    def test_zero_exit_without_file_is_an_error(self):
        with tempfile.TemporaryDirectory() as folder:
            service = DownloadService(Path(folder))
            job = {"id": "test", "request": validate_request({"url": "https://youtu.be/a"}), "state": "running", "logs": [], "files": []}
            service.jobs = [job]
            process = type("FakeProcess", (), {"stdout": io.StringIO(''), "wait": lambda self: 0})()
            with patch("downloader_ui.service.subprocess.Popen", return_value=process):
                service._run(job)
            self.assertEqual(job["state"], "error")

    def test_subtitle_delivery_and_unavailable_states(self):
        for delivered in [True, False]:
            with self.subTest(delivered=delivered), tempfile.TemporaryDirectory() as folder:
                service = DownloadService(folder)
                target = Path(folder) / "captions.en.srt"
                if delivered:
                    target.write_text("1\n00:00:00,000 --> 00:00:01,000\nHello\n")
                job = {"id": "srt", "request": validate_request({"url": "https://youtu.be/a", "mode": "subtitles"}), "state": "running", "logs": [], "files": []}
                service.jobs = [job]
                payload = [{"__files_to_move": {str(target): str(target)}}]
                output = 'UI_SUBS:' + json.dumps(payload) + '\n'
                process = type("FakeProcess", (), {"stdout": io.StringIO(output), "wait": lambda self: 0})()
                with patch("downloader_ui.service.subprocess.Popen", return_value=process):
                    service._run(job)
                self.assertEqual(job["state"], "completed" if delivered else "unavailable")
                self.assertEqual(job["files"], [str(target)] if delivered else [])

    def test_cancel_before_spawn_does_not_launch_process(self):
        with tempfile.TemporaryDirectory() as folder:
            service = DownloadService(Path(folder))
            job = {"id": "test", "state": "cancelling"}
            service.jobs = [job]
            with patch("downloader_ui.service.subprocess.Popen") as launch:
                service._run(job)
            launch.assert_not_called()
            self.assertEqual(job["state"], "cancelled")

    def test_interrupted_history_can_be_retried(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "history.json").write_text(json.dumps([{"id": "test", "state": "running"}]))
            self.assertEqual(DownloadService(Path(folder)).snapshot()["jobs"][0]["state"], "interrupted")


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.server = create_server(0, self.temp.name)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        with urlopen(self.url) as response:
            html = response.read().decode()
        self.token = html.split('name="app-session" content="')[1].split('"')[0]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def test_state_requires_session(self):
        with self.assertRaises(HTTPError) as caught:
            urlopen(self.url + "/api/state")
        self.assertEqual(caught.exception.code, 403)
        request = Request(self.url + "/api/state", headers={"X-App-Token": self.token})
        with urlopen(request) as response:
            self.assertIn("health", json.load(response))

    def audio_fixture(self):
        path = Path(self.temp.name) / "Chapter 1.mp3"
        path.write_bytes(b"0123456789")
        self.server.service.jobs = [{"id": "abc", "files": [str(path)], "request": {
            "output": self.temp.name, "mode": "audio"}}]
        with urlopen(self.url) as page:
            cookie = page.headers["Set-Cookie"].split(";", 1)[0]
        return self.url + "/audio/abc/0", {"Cookie": cookie}

    def test_plays_recorded_mp3_and_seeks(self):
        url, headers = self.audio_fixture()
        with urlopen(Request(url, headers=headers)) as response:
            self.assertEqual(response.headers["Content-Type"], "audio/mpeg")
            self.assertEqual(response.read(), b"0123456789")
        for interval, expected, content_range in [
            ("2-5", b"2345", "2-5"), ("7-", b"789", "7-9"), ("-2", b"89", "8-9")]:
            with self.subTest(interval=interval), urlopen(Request(
                    url, headers={**headers, "Range": "bytes=" + interval})) as response:
                self.assertEqual(response.status, 206)
                self.assertEqual(response.headers["Content-Range"], f"bytes {content_range}/10")
                self.assertEqual(response.read(), expected)
        with self.assertRaises(HTTPError) as caught:
            urlopen(Request(url, headers={**headers, "Range": "bytes=10-"}))
        self.assertEqual(caught.exception.code, 416)

    def test_playback_requires_session_and_existing_recorded_audio(self):
        url, headers = self.audio_fixture()
        with self.assertRaises(HTTPError) as caught:
            urlopen(url)
        self.assertEqual(caught.exception.code, 403)
        job = self.server.service.jobs[0]
        path = Path(job["files"][0])
        for mode, output, filename in [("video", path.parent, path),
                ("audio", path.parent / "other", path), ("audio", path.parent, path.with_suffix(".vtt")),
                ("audio", path.parent, path.with_name("moved.mp3"))]:
            with self.subTest(mode=mode, filename=filename), self.assertRaises(HTTPError) as caught:
                job.update(files=[str(filename)], request={"mode": mode, "output": str(output)})
                urlopen(Request(url, headers=headers))
            self.assertEqual(caught.exception.code, 404)

    def test_mutation_rejects_cross_origin(self):
        request = Request(self.url + "/api/download", data=b'{}', headers={"X-App-Token": self.token, "Origin": "https://example.org"})
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertEqual(caught.exception.code, 403)

    def test_invalid_download_returns_actionable_error(self):
        request = Request(self.url + "/api/download", data=b'{"url":"https://example.org"}', headers={"X-App-Token": self.token})
        with self.assertRaises(HTTPError) as caught:
            urlopen(request)
        self.assertEqual(caught.exception.code, 400)
        self.assertIn("YouTube", json.load(caught.exception)["error"])

    def test_arbitrary_files_are_not_served(self):
        with self.assertRaises(HTTPError) as caught:
            urlopen(self.url + "/../Cargo.toml")
        self.assertEqual(caught.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
