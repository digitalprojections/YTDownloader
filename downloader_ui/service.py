"""Download process lifecycle, independent of the HTTP interface."""
import hashlib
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
MODES = {"video", "audio", "subtitles", "transcribe", "react"}
TRANSCRIBE_MODELS = {"base", "small", "large-v3-turbo"}
MEDIA_EXTENSIONS = {".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus", ".wma", ".webm",
                    ".mp4", ".mkv", ".mov", ".avi", ".wmv", ".m4v", ".mpg", ".mpeg", ".ts", ".3gp"}
VIDEO_EXTENSIONS = {".mp4", ".mkv", ".webm", ".mov", ".avi", ".wmv", ".m4v", ".mpg", ".mpeg", ".ts", ".3gp"}
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"}
DEFAULTS = {"output": str(DEFAULT_OUTPUT), "quality": "best", "mode": "video", "playlist": False, "language": "en",
            "speech_language": "auto", "model": "small", "layout": "pip", "position": "br", "size": 30, "audio": "duck"}
REACT_LAYOUTS = {"pip", "side", "stack"}
REACT_POSITIONS = {"br", "bl", "tr", "tl"}
REACT_AUDIO = {"duck", "mix", "main", "reaction"}
LANGUAGE_CODE = r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*"


def js_runtime():
    bundled = BUNDLED_BIN / ("deno.exe" if os.name == "nt" else "deno")
    if bundled.is_file():
        return f"deno:{bundled}"
    return "node" if shutil.which("node") or not shutil.which("deno") else "deno"


def is_youtube_link(url):
    parts = urlsplit(url)
    return (parts.scheme in {"http", "https"} and parts.netloc.lower() in YOUTUBE_HOSTS
            and not any(c.isspace() or ord(c) < 32 for c in url))


def local_media(url, what="a video or audio file"):
    """Resolve a pasted file path (quotes from "Copy as path" allowed) or raise a friendly error."""
    source = Path(url.strip().strip('"').strip("'")).expanduser()
    if not source.is_file():
        raise ValueError(f"Enter a YouTube link, or the full path of {what} on this computer.")
    if source.suffix.lower() not in MEDIA_EXTENSIONS:
        raise ValueError("That file type isn't supported. Use a common video or audio file, such as MP4, MKV, MP3, or WAV.")
    return str(source.resolve())


def validate_request(data):
    if not isinstance(data, dict):
        raise ValueError("Invalid download request.")
    url = str(data.get("url", "")).strip()
    result = {**DEFAULTS, **{k: data[k] for k in DEFAULTS if k in data}, "url": url}
    if result["quality"] not in QUALITIES or result["mode"] not in MODES:
        raise ValueError("Choose an available format and quality.")
    is_link = is_youtube_link(url)
    if result["mode"] == "react":
        reaction = str(data.get("react_url", "")).strip()
        if not url:
            raise ValueError("Enter the main clip: a YouTube link or a video file on this computer.")
        if not reaction:
            raise ValueError("Enter the reaction clip: a YouTube link or a video file on this computer.")
        result["url"] = url if is_link else local_media(url, "the main video file")
        result["react_url"] = reaction if is_youtube_link(reaction) else local_media(reaction, "the reaction video file")
        result["playlist"] = False
        try:
            result["offset"] = round(min(36000.0, max(0.0, float(data.get("offset") or 0))), 2)
        except (TypeError, ValueError):
            raise ValueError("Enter when the reaction starts, in seconds (for example 0 or 2.5).")
    elif result["mode"] == "transcribe" and not is_link and not urlsplit(url).scheme.startswith("http"):
        result["url"] = local_media(url)
        result["playlist"] = False
    elif not is_link:
        raise ValueError("Enter a valid YouTube video or playlist link.")
    if result["layout"] not in REACT_LAYOUTS or result["position"] not in REACT_POSITIONS or result["audio"] not in REACT_AUDIO:
        raise ValueError("Choose a reaction layout, corner and sound option.")
    if not isinstance(result["size"], (int, float)) or isinstance(result["size"], bool) or not 15 <= result["size"] <= 60:
        raise ValueError("Choose a reaction size between 15% and 60%.")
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


def settings_only(settings):
    """Validate remembered options without needing a real source (React needs two clips to validate)."""
    mode = settings.get("mode", "video")
    if mode not in MODES:
        raise ValueError("Unknown mode.")
    checked = validate_request({**settings, "url": "https://youtu.be/settings", "mode": "video"})
    return {**{k: checked[k] for k in DEFAULTS}, "mode": mode}


def is_local_file(request):
    return request["mode"] == "transcribe" and not request["url"].startswith(("http://", "https://"))


def is_local(url):
    return not url.startswith(("http://", "https://"))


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
    elif request["mode"] == "react":  # Source clip for the compositor: keep it to 1080p unless asked otherwise.
        height = "1080" if request["quality"] == "best" else request["quality"]
        command += ["--format", f"bv*[height<={height}]+ba/b[height<={height}]/b", "--merge-output-format", "mkv"]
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


def react_command(request, main, reaction):
    engine = [sys.executable, "--react"] if FROZEN else [sys.executable, "-m", "downloader_ui.react"]
    return [*engine, "--main", str(main), "--reaction", str(reaction), "--output", request["output"],
            "--layout", request["layout"], "--position", request["position"], "--size", str(request["size"]),
            "--offset", str(request.get("offset", 0)), "--audio", request["audio"]]


def compose_command(spec_path):
    engine = [sys.executable, "--react"] if FROZEN else [sys.executable, "-m", "downloader_ui.react"]
    return [*engine, "--spec", str(spec_path)]


def _number(data, key, low, high, default=None):
    value = data.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"Invalid editor value: {key}.")
    return float(value)


def validate_compose(data, resolve):
    """Check a layout sent by the reaction editor. `resolve` maps a media id or path to a real file path."""
    canvas = data.get("canvas") or {}
    W, H = _number(canvas, "w", 64, 4096), _number(canvas, "h", 64, 4096)
    spec = {"canvas": {"w": W, "h": H}, "layers": {}}
    for key, what in (("target", "target clip"), ("influencer", "influencer clip")):
        path = resolve(str(data.get(key) or ""))
        if not path:
            raise ValueError(f"Choose the {what} first.")
        spec[key] = path
        layer = (data.get("layers") or {}).get(key) or {}
        spec["layers"][key] = {"x": _number(layer, "x", -4 * W, 4 * W), "y": _number(layer, "y", -4 * H, 4 * H),
                               "w": _number(layer, "w", 8, 8 * W), "h": _number(layer, "h", 8, 8 * H),
                               "fit": "contain" if layer.get("fit") == "contain" else "cover",
                               "px": _number(layer, "px", 0, 1, 0.5), "py": _number(layer, "py", 0, 1, 0.5),
                               "border": int(_number(layer, "border", 0, 40, 0)), "hidden": bool(layer.get("hidden"))}
    order = data.get("order") or ["target", "influencer"]
    if sorted(order) != ["influencer", "target"]:
        raise ValueError("Invalid layer order.")
    spec["order"] = list(order)
    spec["offset"] = _number(data, "offset", -36000, 36000, 0)
    spec["trim_start"] = _number(data, "trim_start", 0, 360000, 0)
    spec["inf_in"] = _number(data, "inf_in", 0, 360000, 0)
    inf_out = data.get("inf_out")
    spec["inf_out"] = None if inf_out in (None, 0) else _number(data, "inf_out", 0, 360000)
    trim_end = data.get("trim_end")
    spec["trim_end"] = None if trim_end in (None, 0) else _number(data, "trim_end", 0, 360000)
    clips = data.get("clips")
    if clips is not None:
        if not isinstance(clips, dict):
            raise ValueError("Invalid timeline.")
        spec["clips"] = {}
        for key in ("target", "influencer"):
            items = clips.get(key) or []
            if not isinstance(items, list) or len(items) > 300:
                raise ValueError("Invalid timeline.")
            checked = []
            for clip in items:
                if not isinstance(clip, dict):
                    raise ValueError("Invalid timeline clip.")
                c_in, c_out = _number(clip, "in", 0, 360000), _number(clip, "out", 0, 363600)
                if c_out - c_in < 0.04:
                    raise ValueError("A clip on the timeline is too short.")
                checked.append({"in": c_in, "out": c_out, "start": _number(clip, "start", 0, 360000), "rev": bool(clip.get("rev"))})
            spec["clips"][key] = checked
        if not any(spec["clips"].values()):
            raise ValueError("The timeline is empty. Add a clip first.")
    spec["vol_target"] = _number(data, "vol_target", 0, 2, 1)
    spec["vol_influencer"] = _number(data, "vol_influencer", 0, 2, 1)
    spec["duck"] = bool(data.get("duck", True))
    output = data.get("output")
    if not isinstance(output, str) or not output.strip():
        raise ValueError("Enter a destination folder.")
    spec["output"] = str(Path(output).expanduser().resolve())
    return spec


def clean_category(name):
    """User category label: trimmed, single line, at most 40 characters ('' = no category)."""
    if not isinstance(name, str):
        raise ValueError("Invalid category.")
    return " ".join(name.split())[:40]


def open_file_dialog(title, folder):
    """Standard Windows "Open" dialog, shown in front of the window the user is looking at (the browser).

    Runs in-process through comdlg32 so it needs no helper program and can be owned by the browser
    window: an owned dialog always opens on top of it instead of behind it. Returns a path or None."""
    import ctypes
    from ctypes import wintypes

    class OPENFILENAMEW(ctypes.Structure):
        _fields_ = [("lStructSize", wintypes.DWORD), ("hwndOwner", wintypes.HWND), ("hInstance", wintypes.HINSTANCE),
                    ("lpstrFilter", wintypes.LPCWSTR), ("lpstrCustomFilter", wintypes.LPWSTR), ("nMaxCustFilter", wintypes.DWORD),
                    ("nFilterIndex", wintypes.DWORD), ("lpstrFile", wintypes.LPWSTR), ("nMaxFile", wintypes.DWORD),
                    ("lpstrFileTitle", wintypes.LPWSTR), ("nMaxFileTitle", wintypes.DWORD), ("lpstrInitialDir", wintypes.LPCWSTR),
                    ("lpstrTitle", wintypes.LPCWSTR), ("Flags", wintypes.DWORD), ("nFileOffset", wintypes.WORD),
                    ("nFileExtension", wintypes.WORD), ("lpstrDefExt", wintypes.LPCWSTR), ("lCustData", wintypes.LPARAM),
                    ("lpfnHook", ctypes.c_void_p), ("lpTemplateName", wintypes.LPCWSTR), ("pvReserved", ctypes.c_void_p),
                    ("dwReserved", wintypes.DWORD), ("FlagsEx", wintypes.DWORD)]

    user32, comdlg32, ole32 = ctypes.windll.user32, ctypes.windll.comdlg32, ctypes.windll.ole32
    user32.GetForegroundWindow.restype = wintypes.HWND
    ole32.CoInitializeEx(None, 0x2)  # apartment-threaded, needed by the Explorer-style dialog
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        patterns = ";".join("*" + ext for ext in sorted(VIDEO_EXTENSIONS))
        file_filter = f"Video files\0{patterns}\0All files\0*.*\0\0"
        dialog = OPENFILENAMEW()
        dialog.lStructSize = ctypes.sizeof(OPENFILENAMEW)
        dialog.hwndOwner = user32.GetForegroundWindow()
        dialog.lpstrFilter = file_filter
        dialog.nFilterIndex = 1
        dialog.lpstrFile = ctypes.cast(buffer, wintypes.LPWSTR)
        dialog.nMaxFile = len(buffer)
        dialog.lpstrInitialDir = folder if Path(folder).is_dir() else None
        dialog.lpstrTitle = title
        # OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_HIDEREADONLY | OFN_DONTADDTORECENT
        dialog.Flags = 0x80000 | 0x1000 | 0x800 | 0x8 | 0x4 | 0x2000000
        return buffer.value if comdlg32.GetOpenFileNameW(ctypes.byref(dialog)) else None
    finally:
        ole32.CoUninitialize()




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
        self.media = {}  # id -> file path the editor may preview
        try:
            saved_categories = json.loads((self.data_dir / "categories.json").read_text(encoding="utf-8"))
            self.categories = [clean_category(c) for c in saved_categories if clean_category(c)]
        except (OSError, ValueError, TypeError):
            self.categories = []
        try:
            saved = json.loads((self.data_dir / "settings.json").read_text(encoding="utf-8"))
            self.settings = settings_only(saved)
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
        checked = settings_only(settings)
        with self.lock:
            self.settings = checked
            self._write("settings.json", self.settings)

    def health(self):
        return {"engine": importlib.util.find_spec("yt_dlp") is not None,
                "ffmpeg": shutil.which("ffmpeg") is not None,
                "javascript": bool(shutil.which("node") or shutil.which("deno")),
                "transcriber": importlib.util.find_spec("faster_whisper") is not None}

    def snapshot(self):
        with self.lock:
            return {"jobs": json.loads(json.dumps(self.jobs)), "settings": dict(self.settings), "health": self.health(),
                    "categories": list(self.categories)}

    # ---- Categories (labels for organizing the downloads list; files are not moved) -------------
    def _save_categories(self):
        self._write("categories.json", self.categories)
        self._write("history.json", self.jobs)

    def _remember_category(self, name):
        if name and name.lower() not in {c.lower() for c in self.categories}:
            self.categories.append(name)
            self.categories.sort(key=str.lower)
        return next((c for c in self.categories if c.lower() == name.lower()), name) if name else ""

    def set_category(self, job_id, name):
        name = clean_category(name)
        with self.lock:
            job = next((j for j in self.jobs if j["id"] == job_id), None)
            if not job:
                raise ValueError("Item not found.")
            job["category"] = self._remember_category(name)
            self._save_categories()

    def edit_category(self, action, name, new_name=""):
        name, new_name = clean_category(name), clean_category(new_name)
        with self.lock:
            if action == "add":
                if not name:
                    raise ValueError("Enter a category name.")
                self._remember_category(name)
            elif action in {"rename", "delete"}:
                if name not in self.categories:
                    raise ValueError("Category not found.")
                self.categories.remove(name)
                replacement = self._remember_category(new_name) if action == "rename" and new_name else ""
                for job in self.jobs:
                    if job.get("category") == name:
                        job["category"] = replacement
            else:
                raise ValueError("Unknown category action.")
            self._save_categories()

    def start(self, data):
        if isinstance(data, dict) and data.get("mode") == "compose":
            return self.start_compose(data)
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
            title = (Path(request["url"]).stem if is_local_file(request)
                     else "Reaction video" if request["mode"] == "react" else "Connecting to YouTube…")
            job = {"id": uuid.uuid4().hex, "request": request, "title": title,
                   "category": self._remember_category(clean_category(data.get("category") or "")),
                   "state": "running", "stage": "Preparing download", "progress": None,
                   "speed": None, "eta": None, "files": [], "logs": [], "created": time.time(), "message": ""}
            self.jobs.insert(0, job)
            self.jobs = self.jobs[:50]
            self._write("history.json", self.jobs)
            self._write("categories.json", self.categories)
            threading.Thread(target=self._run, args=(job,), daemon=True).start()
            return job["id"]

    # ---- Reaction editor -------------------------------------------------------------------------
    def register_media(self, path):
        source = Path(str(path).strip().strip('"').strip("'")).expanduser()
        if not source.is_file():
            raise ValueError("That file doesn't exist. Check the path.")
        if source.suffix.lower() not in VIDEO_EXTENSIONS:
            raise ValueError("Choose a video file, such as MP4, MKV, WebM or MOV.")
        source = source.resolve()
        media_id = hashlib.sha1(str(source).lower().encode("utf-8")).hexdigest()[:16]
        with self.lock:
            self.media[media_id] = str(source)
        stat = source.stat()
        return {"id": media_id, "name": source.name, "path": str(source), "size": stat.st_size, "modified": stat.st_mtime}

    def resolve_media(self, value):
        with self.lock:
            if value in self.media:
                return self.media[value]
        try:
            return self.register_media(value)["path"] if value else None
        except ValueError:
            return None

    def media_file(self, media_id):
        with self.lock:
            path = self.media.get(media_id)
        if not path or not Path(path).is_file():
            raise FileNotFoundError
        return Path(path)

    def list_media(self):
        """Videos in the destination folder plus finished downloads, newest first."""
        with self.lock:
            folder = Path(self.settings["output"])
            candidates = [Path(f) for job in self.jobs if job.get("state") == "completed" for f in job.get("files", [])]
        try:
            candidates += [p for p in folder.iterdir() if p.is_file()]
        except OSError:
            pass
        seen, items = set(), []
        for path in candidates:
            key = str(path).lower()
            if key in seen or path.suffix.lower() not in VIDEO_EXTENSIONS or ".part" in path.name or not path.is_file():
                continue
            seen.add(key)
            items.append(self.register_media(path))
        return sorted(items, key=lambda item: item["modified"], reverse=True)[:200]

    def media_peaks(self, media_id):
        """Audio loudness envelope for the editor's waveform: `rate` values per second, scaled 0..1."""
        from array import array
        path = self.media_file(media_id)
        key = (str(path), path.stat().st_mtime)
        cache = self.__dict__.setdefault("_peaks", {})
        if key in cache:
            return cache[key]
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        result = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", "1000", "-f", "s16le", "-"],
                                capture_output=True, timeout=600, creationflags=flags)
        samples = array("h")
        samples.frombytes(result.stdout[:len(result.stdout) // 2 * 2])
        rate = 50 if len(samples) <= 1000 * 1800 else 10
        step = 1000 // rate
        peaks = [max(max(samples[i:i + step]), -min(samples[i:i + step])) for i in range(0, len(samples) - step + 1, step)]
        top = max(peaks, default=0) or 1
        data = {"rate": rate, "peaks": [round(p / top, 3) for p in peaks]}
        if len(cache) > 20:
            cache.clear()
        cache[key] = data
        return data

    def pick_file(self, title="Choose a video"):
        """Native Windows open-file dialog (the browser can't give the app a real file path)."""
        if os.name != "nt":
            raise ValueError("The file picker is only available on Windows. Paste the file path instead.")
        with self.lock:
            folder = self.settings["output"]
            if getattr(self, "picking", False):
                raise ValueError("A file window is already open. Finish or cancel it first.")
            self.picking = True
        try:
            chosen = open_file_dialog(title, folder)
        finally:
            with self.lock:
                self.picking = False
        return self.register_media(chosen) if chosen else None

    def start_compose(self, data):
        spec = validate_compose(data, self.resolve_media)
        if not self.health()["ffmpeg"]:
            raise ValueError("FFmpeg is unavailable. Install it on PATH (or re-download YTDownloader), then restart.")
        with self.lock:
            if self.stopping:
                raise ValueError("The app is shutting down.")
            if any(j["state"] in {"running", "cancelling"} for j in self.jobs):
                raise ValueError("Another job is running. Wait for it to finish or cancel it.")
            Path(spec["output"]).mkdir(parents=True, exist_ok=True)
            request = {"mode": "compose", "url": spec["target"], "output": spec["output"], "playlist": False, **spec}
            job = {"id": uuid.uuid4().hex, "request": request, "title": f"Reaction · {Path(spec['target']).stem}",
                   "category": self._remember_category(clean_category(data.get("category") or "")),
                   "state": "running", "stage": "Preparing render", "progress": None,
                   "speed": None, "eta": None, "files": [], "logs": [], "created": time.time(), "message": ""}
            self.jobs.insert(0, job)
            self.jobs = self.jobs[:50]
            self._write("history.json", self.jobs)
            self._write("categories.json", self.categories)
            threading.Thread(target=self._run, args=(job,), daemon=True).start()
            return job["id"]

    def _compose(self, job):
        folder = self.data_dir / "compose"
        folder.mkdir(parents=True, exist_ok=True)
        spec_path = folder / f"{job['id']}.json"
        keys = ("canvas", "layers", "order", "clips", "offset", "trim_start", "trim_end", "inf_in", "inf_out", "vol_target", "vol_influencer",
                "duck", "output", "target", "influencer")
        spec_path.write_text(json.dumps({k: job["request"].get(k) for k in keys}, ensure_ascii=False), encoding="utf-8")
        try:
            return self._execute(job, compose_command(spec_path))
        finally:
            spec_path.unlink(missing_ok=True)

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
                    if info.get("title") and job.get("request", {}).get("mode") != "react":
                        job["title"] = str(info["title"])
                    job["stage"] = job.get("download_stage") or "Downloading media"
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
                        if job.get("request", {}).get("mode") != "react":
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

    def _react(self, job):
        """Fetch any YouTube sources into a temporary folder, then combine the two clips."""
        request = job["request"]
        temporary = Path(request["output"]) / f".ytdownloader-react-{job['id'][:8]}"
        sources = []
        try:
            for key, name in (("url", "main clip"), ("react_url", "reaction clip")):
                url = request[key]
                if is_local(url):
                    sources.append(url)
                    continue
                with self.lock:
                    job["download_stage"] = f"Downloading {name}"
                    job["stage"], job["progress"] = job["download_stage"], None
                    job["files"] = []
                code = self._execute(job, build_command({**request, "url": url}, str(temporary / key)))
                with self.lock:
                    fetched, job["files"] = job["files"], []
                if code != 0 or not fetched:
                    return code if code != 0 else 1
                sources.append(fetched[0])
            with self.lock:
                job["title"] = f"Reaction · {Path(sources[0]).stem}"
                job.pop("download_stage", None)
            return self._execute(job, react_command(request, *sources))
        finally:
            shutil.rmtree(temporary, ignore_errors=True)  # Downloaded sources are only an intermediate step.

    def _run(self, job):
        try:
            with self.lock:
                if job["state"] == "cancelling":  # Cancelled before anything was launched.
                    job["state"] = "cancelled"
                    return
            mode = job["request"]["mode"]
            code = (self._transcribe(job) if mode == "transcribe" else self._react(job) if mode == "react"
                    else self._compose(job) if mode == "compose" else self._execute(job, build_command(job["request"])))
            with self.lock:
                if job["state"] == "cancelling":
                    job.update(state="cancelled", stage="Cancelled",
                               message="Partial files are preserved. Retry to resume." if job["request"]["mode"] not in {"transcribe", "react", "compose"}
                               else "Cancelled. Retry to start again.")
                elif code == 0 and job["files"]:
                    job.update(state="completed", stage="Complete", progress=100,
                               message="Your reaction video is ready." if job["request"]["mode"] in {"react", "compose"} else "Your files are ready.")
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
        """A playable result file: MP3 for audio downloads, MP4 for reaction videos."""
        allowed = {"audio": ".mp3", "react": ".mp4", "compose": ".mp4"}
        with self.lock:
            job = next((j for j in self.jobs if j["id"] == job_id), None)
            if not job or job["request"]["mode"] not in allowed or not 0 <= index < len(job["files"]):
                raise FileNotFoundError
            path = Path(job["files"][index]).resolve()
            folder = Path(job["request"]["output"]).resolve()
            suffix = allowed[job["request"]["mode"]]
        if path.suffix.lower() != suffix or not path.is_relative_to(folder) or not path.is_file():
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
