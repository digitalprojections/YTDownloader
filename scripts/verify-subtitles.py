"""Verify real yt-dlp/FFmpeg subtitle conversion without provider requests."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from downloader_ui.service import DownloadService, build_command, validate_request


def main():
    with tempfile.TemporaryDirectory(prefix="ytdownloader-srt-") as folder:
        root = Path(folder)
        metadata = root / "fixture.info.json"
        metadata.write_text(json.dumps({
            "id": "subtitle-fixture", "title": "Subtitle verification", "extractor": "generic",
            "webpage_url": "https://example.invalid/fixture", "url": "https://example.invalid/video.mp4",
            "ext": "mp4", "subtitles": {"en": [{"ext": "vtt", "data":
                "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello from YTDownloader.\n"}]}
        }), encoding="utf-8")
        request = validate_request({"url": "https://youtu.be/fixture", "output": str(root), "mode": "subtitles"})
        command = build_command(request)[:-2] + ["--load-info-json", str(metadata)]
        result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
        if result.returncode:
            raise RuntimeError(result.stderr)
        service = DownloadService(root / "state")
        job = {"request": request, "files": [], "logs": []}
        for line in result.stdout.splitlines():
            service.consume(job, line)
        assert len(job["files"]) == 1, result.stdout + result.stderr
        subtitle = Path(job["files"][0])
        content = subtitle.read_text(encoding="utf-8-sig")
        assert subtitle.suffix == ".srt" and "Hello from YTDownloader." in content
        assert "00:00:00,000 --> 00:00:01,000" in content
        assert not list(root.glob("*.mp4")), "Media should not be downloaded"
        print("Verified: real yt-dlp/FFmpeg VTT-to-SRT conversion, delivered-file tracking, no video download.")


if __name__ == "__main__":
    main()
