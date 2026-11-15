import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from downloader_ui.service import DownloadService, build_command, transcribe_command, validate_request
from downloader_ui.transcribe import free_name, timestamp


def fake_process(output, code=0):
    return type("FakeProcess", (), {"stdout": io.StringIO(output), "wait": lambda self: code, "poll": lambda self: code})()


class TranscribeRequestTests(unittest.TestCase):
    def test_local_file_is_accepted_and_quotes_are_stripped(self):
        with tempfile.TemporaryDirectory() as folder:
            media = Path(folder) / "lesson one.mp4"
            media.write_bytes(b"x")
            request = validate_request({"url": f'"{media}"', "mode": "transcribe", "output": folder, "playlist": True})
            self.assertEqual(request["url"], str(media.resolve()))
            self.assertFalse(request["playlist"])
            command = transcribe_command(request, request["url"])
            self.assertIn("--input", command)
            self.assertEqual(command[command.index("--model") + 1], "small")
            self.assertEqual(command[command.index("--language") + 1], "auto")

    def test_local_files_rejected_outside_transcribe_or_when_missing_or_unsupported(self):
        with tempfile.TemporaryDirectory() as folder:
            media = Path(folder) / "clip.mp4"
            media.write_bytes(b"x")
            notes = Path(folder) / "notes.docx"
            notes.write_bytes(b"x")
            for data in [{"url": str(media), "mode": "video"},
                         {"url": str(Path(folder) / "missing.mp4"), "mode": "transcribe"},
                         {"url": str(notes), "mode": "transcribe"},
                         {"url": "https://example.com/video.mp4", "mode": "transcribe"}]:
                with self.assertRaises(ValueError):
                    validate_request({**data, "output": folder})

    def test_language_and_model_validation(self):
        base = {"url": "https://youtu.be/a", "mode": "transcribe", "output": "out"}
        self.assertEqual(validate_request({**base, "speech_language": "uz"})["speech_language"], "uz")
        for bad in [{"speech_language": "1x"}, {"speech_language": "e n"}, {"model": "huge"}]:
            with self.assertRaises(ValueError):
                validate_request({**base, **bad})

    def test_youtube_transcription_fetches_best_audio_into_given_folder(self):
        request = validate_request({"url": "https://youtu.be/a", "mode": "transcribe", "output": "out"})
        command = build_command(request, "temp-audio")
        self.assertEqual(command[command.index("--format") + 1], "ba/b")
        self.assertEqual(command[command.index("--paths") + 1], "temp-audio")
        self.assertNotIn("--extract-audio", command)


class TranscribeHelpersTests(unittest.TestCase):
    def test_srt_timestamps(self):
        self.assertEqual(timestamp(0), "00:00:00,000")
        self.assertEqual(timestamp(3725.5049), "01:02:05,505")

    def test_existing_transcripts_are_not_overwritten(self):
        with tempfile.TemporaryDirectory() as folder:
            (Path(folder) / "talk.srt").write_text("old")
            self.assertEqual(free_name(Path(folder), "talk", ".srt").name, "talk (2).srt")


class TranscribeLifecycleTests(unittest.TestCase):
    def test_progress_and_stage_lines(self):
        with tempfile.TemporaryDirectory() as folder:
            service = DownloadService(Path(folder))
            job = {"logs": [], "files": [], "request": {"mode": "transcribe"}}
            service.consume(job, 'UI_TSTAGE:"Transcribing speech · EN"')
            self.assertEqual(job["stage"], "Transcribing speech · EN")
            service.consume(job, 'UI_TPROGRESS:{"done": 30, "total": 120}')
            self.assertEqual(job["progress"], 25)

    def test_youtube_link_downloads_audio_then_transcribes_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as folder:
            service = DownloadService(Path(folder) / "data")
            request = validate_request({"url": "https://youtu.be/a", "mode": "transcribe", "output": folder})
            job = {"id": "abcdef1234", "request": request, "state": "running", "files": [], "logs": [], "title": ""}
            service.jobs = [job]
            temporary = Path(folder) / ".ytdownloader-audio-abcdef12"
            temporary.mkdir()
            audio = temporary / "Talk [a].webm"
            audio.write_bytes(b"x")
            srt, txt = Path(folder) / "Talk [a].srt", Path(folder) / "Talk [a].txt"
            srt.write_text("1"); txt.write_text("t")
            outputs = [fake_process("UI_FILE:" + json.dumps(str(audio)) + "\n"),
                       fake_process("UI_FILE:" + json.dumps(str(srt)) + "\nUI_FILE:" + json.dumps(str(txt)) + "\n")]
            with patch("downloader_ui.service.subprocess.Popen", side_effect=outputs) as launch:
                service._run(job)
            self.assertEqual(launch.call_count, 2)
            self.assertIn(str(audio), launch.call_args_list[1].args[0])
            self.assertEqual(job["state"], "completed")
            self.assertEqual(job["files"], [str(srt.resolve()), str(txt.resolve())])
            self.assertFalse(temporary.exists())

    def test_failed_transcription_reports_error(self):
        with tempfile.TemporaryDirectory() as folder:
            media = Path(folder) / "silent.wav"
            media.write_bytes(b"x")
            service = DownloadService(Path(folder) / "data")
            request = validate_request({"url": str(media), "mode": "transcribe", "output": folder})
            job = {"id": "b", "request": request, "state": "running", "files": [], "logs": [], "title": ""}
            service.jobs = [job]
            with patch("downloader_ui.service.subprocess.Popen", return_value=fake_process("ERROR: No speech was detected in this file.\n", 3)):
                service._run(job)
            self.assertEqual(job["state"], "error")
            self.assertIn("No speech", job["message"])


if __name__ == "__main__":
    unittest.main()
