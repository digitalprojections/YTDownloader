"""Download process lifecycle, independent of the HTTP interface."""
import importlib.util
import json
import math
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit
import uuid

FROZEN = getattr(sys, "frozen", False)  # True inside the packaged YTDownloader.exe
ROOT = Path(sys.executable).resolve().parent if FROZEN else Path(__file__).resolve().parent.parent
if FROZEN:
    DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "YTDownloader"
    DEFAULT_OUTPUT = Path.home() / "Downloads" / "YTDownloader"
else:
    DATA_DIR = ROOT / ".local-data"
    DEFAULT_OUTPUT = ROOT / "downloads"
BUNDLED_BIN = ROOT / "bin"
if BUNDLED_BIN.is_dir():  # Portable build ships ffmpeg and deno here; prefer them over system copies.
    os.environ["PATH"] = str(BUNDLED_BIN) + os.pathsep + os.environ.get("PATH", "")
QUALITIES = {"best", "360", "480", "720", "1080", "1440", "2160"}
MODES = {"video", "audio", "subtitles", "transcribe"}
TRANSCRIBE_MODELS = {"base", "small", "large-v3-turbo"}
MEDIA_EXTENSIONS = {".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".wma", ".webm",
                    ".mp4", ".mkv", ".mov", ".avi", ".wmv", ".m4v", ".mpg", ".mpeg", ".ts", ".3gp"}
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"}
DEFAULTS = {"output": str(DEFAULT_OUTPUT), "quality": "best", "mode": "video", "playlist": False, "language": "en",
            "speech_language": "auto", "model": "small"}
LANGUAGE_CODE = r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*"


def js_runtime():
    bundled = BUNDLED_BIN / ("deno.exe" if os.name == "nt" else "deno")
    if bundled.is_file():
        return f"deno:{bundled}"
    return "node" if shutil.which("node") or not shutil.which("deno") else "deno"


def validate_request(data):
    if not isinstance(data, dict):
        raise ValueError("Invalid download request.")
    url = str(data.get("url", "")).strip()
    result = {**DEFAULTS, **{k: data[k] for k in DEFAULTS if k in data}, "url": url}
    if result["quality"] not in QUALITIES or result["mode"] not in MODES:
        raise ValueError("Choose an available format and quality.")
    parts = urlsplit(url)
    is_link = (parts.scheme in {"http", "https"} and parts.netloc.lower() in YOUTUBE_HOSTS
               and not any(c.isspace() or ord(c) < 32 for c in url))
    if result["mode"] == "transcribe" and not is_link and not parts.scheme.startswith("http"):
        source = Path(url.strip('"').strip("'")).expanduser()
        if not source.is_file():
            raise ValueError("Enter a YouTube link, or the full path of a video or audio file on this computer.")
        if source.suffix.lower() not in MEDIA_EXTENSIONS:
            raise ValueError("That file type isn't supported. Use a common video or audio file, such as MP4, MKV, MP3, or WAV.")
        result["url"] = str(source.resolve())
        result["playlist"] = False
    elif not is_link:
        raise ValueError("Enter a valid YouTube video or playlist link.")
    if not isinstance(result["language"], str) or not re.fullmatch(LANGUAGE_CODE + "|all", result["language"]):
        raise ValueError("Enter a subtitle language code, such as en, ja, uz, or all.")
    if not isinstance(result["speech_language"], str) or not re.fullmatch(LANGUAGE_CODE + "|auto", result["speech_language"]):
        raise ValueError("Enter a spoken language code, such as en, ja, uz, or auto.")
    if result["model"] not in TRANSCRIBE_MODELS:
        raise ValueError("Choose a transcription accuracy.")
    if not isinstance(result["playlist"], bool):
        raise ValueError("Invalid playlist option.")
    if not isinstance(result["output"], str) or not result["output"].strip():
        raise ValueError("Enter a destination folder.")
    result["output"] = str(Path(result["output"]).expanduser().resolve())
    if result["mode"] in {"audio", "subtitles"}:
        result["quality"] = "best"
    return result


def is_local_file(request):
    return request["mode"] == "transcribe" and not request["url"].startswith(("http://", "https://"))


def build_command(request, output=None):
    """yt-dlp command. For transcription it fetches the best audio stream into `output`."""
    engine = [sys.executable, "--yt-dlp"] if FROZEN else [sys.executable, "-m", "yt_dlp"]
    command = [*engine, "--ignore-config", "--js-runtimes", js_runtime(),
               "--newline", "--progress", "--continue", "--no-overwrites", "--windows-filenames",
               "--socket-timeout", "30", "--retries", "3",
               "--progress-template", "download:UI_PROGRESS:%(progress)j",
               "--progress-template", "postprocess:UI_STAGE:%(progress.status)s",
               "--print", "after_move:UI_FILE:%(filepath)j",
               "--yes-playlist" if request["playlist"] else "--no-playlist",
               "--paths", output or request["output"], "--output", "%(title).180B [%(id)s].%(ext)s"]
    if request["mode"] == "transcribe":
        command += ["--format", "ba/b"]
    elif request["mode"] == "subtitles":
        command += ["--skip-download", "--write-subs", "--write-auto-subs",
                    "--sub-langs", "all,-live_chat" if request["language"] == "all" else request["language"],
                    "--sub-format", "srt/vtt/best", "--convert-subs", "srt",
                    "--print", "after_video:UI_SUBS:%(requested_downloads)j"]
    elif request["mode"] == "audio":
        command += ["--extract-audio", "--audio-format", "mp3", "--audio-quality", "0"]
    else:
        height = request["quality"]
        fmt = "bv*+ba/b" if height == "best" else f"bv*[height<={height}]+ba/b[height<={height}]"
        command += ["--format", fmt, "--merge-output-format", "mkv"]
    return command + ["--", request["url"]]


def transcribe_command(request, source):
    engine = [sys.executable, "--transcribe"] if FROZEN else [sys.executable, "-m", "downloader_ui.transcribe"]
    return [*engine, "--input", str(source), "--output", request["output"], "--language", request["speech_language"],
            "--model", request["model"], "--models-dir", str(DATA_DIR / "models")]


def finite_number(value):
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None


def error_summary(detail):
    if any(text in detail.lower() for text in ["failed to establish", "unable to download", "timed out", "name resolution"]):
        return "Could not connect to YouTube. Check your connection and retry. Technical details are available below."
    if "video is unavailable" in detail.lower():
        return "This video is unavailable on YouTube. Check the link or try another video."
    return detail if len(detail) <= 240 else detail[:237] + "…"


class DownloadService:
    def __init__(self, data_dir):
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.jobs = []
        self.process = None
        self.stopping = False
        self.settings = dict(DEFAULTS)
        try:
            saved = json.loads((self.data_dir / "settings.json").read_text(encoding="utf-8"))
            checked = validate_request({**saved, "url": "https://youtu.be/settings"})
            self.settings = {k: checked[k] for k in DEFAULTS}
        except (OSError, ValueError, TypeError):
            pass
        try:
            history = json.loads((self.data_dir / "history.json").read_text(encoding="utf-8"))
            for job in history[:50]:
                if job["state"] in {"running", "cancelling"}:
                    job.update(state="interrupted", message="The app closed before this download finished. Retry to resume.")
                elif job["state"] == "error":
                    job["message"] = error_summary(job.get("message", "Download failed."))
                self.jobs.append(job)
        except (OSError, ValueError, TypeError, KeyError):
            self.jobs = []

    def _write(self, name, data):
        temporary = self.data_dir / (name + ".tmp")
        temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(self.data_dir / name)

    def save_settings(self, settings):
        checked = validate_request({**settings, "url": "https://youtu.be/settings"})
        with self.lock:
            self.settings = {k: checked[k] for k in DEFAULTS}
            self._write("settings.json", self.settings)

    def health(self):
        return {"engine": importlib.util.find_spec("yt_dlp") is not None,
                "ffmpeg": shutil.which("ffmpeg") is not None,
                "javascript": bool(shutil.which("node") or shutil.which("deno")),
                "transcriber": importlib.util.find_spec("faster_whisper") is not None}

    def snapshot(self):
        with self.lock:
            return {"jobs": json.loads(json.dumps(self.jobs)), "settings": dict(self.settings), "health": self.health()}

    def start(self, data):
        request = validate_request(data)
        health = self.health()
        if not health["engine"]:
            raise ValueError("yt-dlp is unavailable. Run scripts/setup.ps1 (or re-download YTDownloader), then restart.")
        if request["mode"] == "transcribe" and not health["transcriber"]:
            raise ValueError("The transcriber is unavailable. Run scripts/setup.ps1 (or re-download YTDownloader), then restart.")
        if request["mode"] != "transcribe" and not health["ffmpeg"]:
            raise ValueError("FFmpeg is unavailable. Install it on PATH (or re-download YTDownloader), then restart.")
        with self.lock:
            if self.stopping:
                raise ValueError("The app is shutting down.")
            if any(j["state"] in {"running", "cancelling"} for j in self.jobs):
                raise ValueError("A download is already running. Wait for it to finish or cancel it.")
            Path(request["output"]).mkdir(parents=True, exist_ok=True)
            self.save_settings(request)
            title = Path(request["url"]).stem if is_local_file(request) else "Connecting to YouTube…"
            job = {"id": uuid.uuid4().hex, "request": request, "title": title,
                   "state": "running", "stage": "Preparing download", "progress": None,
                   "speed": None, "eta": None, "files": [], "logs": [], "created": time.time(), "message": ""}
            self.jobs.insert(0, job)
            self.jobs = self.jobs[:50]
            self._write("history.json", self.jobs)
            threading.Thread(target=self._run, args=(job,), daemon=True).start()
            return job["id"]

    def consume(self, job, line):
        with self.lock:
            try:
                if line.startswith("UI_PROGRESS:"):
                    progress = json.loads(line[len("UI_PROGRESS:"):])
                    total = finite_number(progress.get("total_bytes")) or finite_number(progress.get("total_bytes_estimate"))
                    downloaded = finite_number(progress.get("downloaded_bytes")) or 0
                    job["progress"] = min(100, max(0, downloaded / total * 100)) if total and total > 0 else None
                    job["speed"] = finite_number(progress.get("speed"))
                    job["eta"] = finite_number(progress.get("eta"))
                    info = progress.get("info_dict") or {}
                    if info.get("title"):
                        job["title"] = str(info["title"])
                    job["stage"] = "Downloading media"
                    return
                if line.startswith("UI_TSTAGE:"):
                    job["stage"] = str(json.loads(line[len("UI_TSTAGE:"):]))[:120]
                    job["progress"] = None
                    return
                if line.startswith("UI_TPROGRESS:"):
                    progress = json.loads(line[len("UI_TPROGRESS:"):])
                    done, total = finite_number(progress.get("done")), finite_number(progress.get("total"))
                    job["progress"] = min(100, max(0, done / total * 100)) if done is not None and total else None
                    job["speed"] = job["eta"] = None
                    return
                if line.startswith("UI_STAGE:"):
                    job["stage"] = "Processing media"
                    job["progress"] = None
                    return
                if line.startswith("UI_SUBS:"):
                    downloads = json.loads(line[len("UI_SUBS:"):]) or []
                    paths = [path for item in downloads for path in (item.get("__files_to_move") or {}).values() if path]
                    for filename in paths:
                        path = Path(filename).resolve()
                        if path.suffix.lower() == ".srt" and path.is_file() and str(path) not in job["files"]:
                            job["files"].append(str(path))
                            job["title"] = path.stem
                    return
                if line.startswith("UI_FILE:"):
                    if job.get("request", {}).get("mode") == "subtitles":
                        return
                    path = Path(json.loads(line[len("UI_FILE:"):])).resolve()
                    if path.is_file() and str(path) not in job["files"]:
                        job["files"].append(str(path))
                        job["title"] = path.stem
                    return
            except (ValueError, TypeError, OSError, KeyError):
                pass
            job["logs"].append(line[-2000:])
            del job["logs"][:-80]

    def _execute(self, job, command):
        """Run one child process for the job, streaming its output. Returns the exit code, or None if cancelled first."""
        flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
        with self.lock:
            if job["state"] == "cancelling":
                return None
            process = subprocess.Popen(command, cwd=ROOT,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
                creationflags=flags, env={**os.environ, "PYTHONUTF8": "1"})
            self.process = process
        for line in process.stdout:
            self.consume(job, line.strip())
        process.stdout.close()
        code = process.wait()
        with self.lock:
            self.process = None
        return code

    def _transcribe(self, job):
        request = job["request"]
        if is_local_file(request):
            return self._execute(job, transcribe_command(request, request["url"]))
        temporary = Path(request["output"]) / f".ytdownloader-audio-{job['id'][:8]}"
        try:
            code = self._execute(job, build_command(request, str(temporary)))
            with self.lock:
                sources, job["files"] = job["files"], []
            if code != 0 or not sources:
                return code if code != 0 else 1
            for index, source in enumerate(sources):
                if len(sources) > 1:
                    with self.lock:
                        job["stage"] = f"Transcribing {index + 1} of {len(sources)}"
                code = self._execute(job, transcribe_command(request, source))
                if code != 0:
                    return code
            return 0
        finally:
            shutil.rmtree(temporary, ignore_errors=True)  # Fetched audio is only an intermediate step.

    def _run(self, job):
        try:
            with self.lock:
                if job["state"] == "cancelling":  # Cancelled before anything was launched.
                    job["state"] = "cancelled"
                    return
            code = self._transcribe(job) if job["request"]["mode"] == "transcribe" else self._execute(job, build_command(job["request"]))
            with self.lock:
                if job["state"] == "cancelling":
                    job.update(state="cancelled", stage="Cancelled",
                               message="Partial files are preserved. Retry to resume." if job["request"]["mode"] != "transcribe"
                               else "Transcription cancelled. Retry to start again.")
                elif code == 0 and job["files"]:
                    job.update(state="completed", stage="Complete", progress=100, message="Your files are ready.")
                elif code == 0 and job["request"]["mode"] == "subtitles":
                    job.update(state="unavailable", stage="Subtitles unavailable",
                               message="No SRT subtitles were delivered for the selected language. Try another language or video.")
                else:
                    detail = next((line for line in reversed(job["logs"]) if "ERROR:" in line), "No completed file was returned.")
                    job.update(state="error", stage="Failed", message=error_summary(detail))
        except (OSError, ValueError) as error:
            with self.lock:
                job.update(state="error", stage="Failed", message=str(error))
        finally:
            with self.lock:
                self.process = None
                self._write("history.json", self.jobs)

    def cancel(self, job_id):
        with self.lock:
            job = next((j for j in self.jobs if j["id"] == job_id), None)
            if not job or job["state"] != "running":
                raise ValueError("This download is no longer running.")
            job.update(state="cancelling", stage="Cancelling…")
            process = self.process
            # Keep the lock until the kill is issued, preventing PID reuse by a later job.
            if process and process.poll() is None:
                if os.name == "nt":
                    subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                                   capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW, check=False)
                else:
                    process.terminate()

    def audio_file(self, job_id, index):
        with self.lock:
            job = next((j for j in self.jobs if j["id"] == job_id), None)
            if not job or job["request"]["mode"] != "audio" or not 0 <= index < len(job["files"]):
                raise FileNotFoundError
            path = Path(job["files"][index]).resolve()
            folder = Path(job["request"]["output"]).resolve()
        if path.suffix.lower() != ".mp3" or not path.is_relative_to(folder) or not path.is_file():
            raise FileNotFoundError
        return path

    def open_folder(self, job_id):
        with self.lock:
            job = next((j for j in self.jobs if j["id"] == job_id), None)
            if not job:
                raise ValueError("Download not found.")
            folder = Path(job["request"]["output"])
        if not folder.is_dir():
            raise ValueError("The destination folder no longer exists.")
        if os.name == "nt":
            os.startfile(folder)
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)])

    def close(self):
        with self.lock:
            self.stopping = True
            active = next((j for j in self.jobs if j["state"] == "running"), None)
            if active:
                self.cancel(active["id"])
