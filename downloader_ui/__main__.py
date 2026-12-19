"""Loopback-only HTTP face for yt-dlp. No third-party web framework required."""
import argparse
from http.cookies import SimpleCookie, CookieError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import threading
from urllib.parse import parse_qs, urlsplit
import webbrowser

from . import __version__
from .service import DownloadService, DATA_DIR
from urllib.request import urlopen


MEDIA_TYPES = {".mp3": "audio/mpeg", ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4",
               ".webm": "video/webm", ".mkv": "video/webm", ".ogg": "video/ogg"}


def byte_range(header, size):
    if header is None:
        return 0, size
    match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", header)
    if not match or not any(match.groups()):
        raise ValueError
    first, last = match.groups()
    start = int(first) if first else max(0, size - int(last))
    stop = min(size, int(last) + 1) if first and last else size
    if start >= stop:
        raise ValueError
    return start, stop


def create_server(port=8765, data_dir=None):
    service = DownloadService(data_dir or DATA_DIR)
    token = secrets.token_urlsafe(32)
    audio_token = secrets.token_urlsafe(32)
    assets = Path(__file__).parent / "web"

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, status, data, content_type="application/json; charset=utf-8"):
            payload = json.dumps(data).encode() if isinstance(data, (dict, list)) else data
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            if urlsplit(self.path).path in ("/", "/editor") and status == 200:
                self.send_header("Set-Cookie", f"yt_audio={audio_token}; HttpOnly; SameSite=Strict; Path=/audio/")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(payload)

        def trusted_host(self):
            return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

        def serve_audio(self, path):
            cookies = SimpleCookie()
            try:
                cookies.load(self.headers.get("Cookie", ""))
            except CookieError:
                pass
            cookie = cookies.get("yt_audio")
            if not cookie or cookie.value != audio_token:
                return self.reply(403, {"error": "Reload the app to listen."})
            preview = re.fullmatch(r"/audio/m/([0-9a-f]{16})", path)
            match = re.fullmatch(r"/audio/([a-zA-Z0-9_-]+)/([0-9]{1,10})", path)
            if not preview and not match:
                return self.reply(404, {"error": "Track unavailable."})
            try:
                track = (service.media_file(preview[1]) if preview else service.audio_file(match[1], int(match[2]))).open("rb")
            except (OSError, RuntimeError):
                return self.reply(404, {"error": "Media file unavailable."})
            with track:
                size = os.fstat(track.fileno()).st_size
                requested = self.headers.get("Range")
                try:
                    start, stop = byte_range(requested, size)
                except ValueError:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(206 if requested else 200)
                self.send_header("Content-Type", MEDIA_TYPES.get(Path(track.name).suffix.lower(), "application/octet-stream"))
                self.send_header("Accept-Ranges", "bytes")
                self.send_header("Content-Length", str(stop - start))
                self.send_header("Cache-Control", "private, no-store")
                self.send_header("Cross-Origin-Resource-Policy", "same-origin")
                self.send_header("X-Content-Type-Options", "nosniff")
                if requested:
                    self.send_header("Content-Range", f"bytes {start}-{stop - 1}/{size}")
                self.end_headers()
                if self.command == "HEAD":
                    return
                track.seek(start)
                remaining = stop - start
                try:
                    while remaining:
                        chunk = track.read(min(128 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
                except ConnectionError:
                    pass  # Seeking or pausing can close an in-flight media request.

        def do_HEAD(self):
            self.do_GET()

        def do_GET(self):
            if not self.trusted_host():
                return self.reply(403, {"error": "Invalid local host."})
            path = urlsplit(self.path).path
            if path.startswith("/audio/"):
                return self.serve_audio(path)
            if path == "/api/media/peaks":
                if self.headers.get("X-App-Token") != token:
                    return self.reply(403, {"error": "Invalid session."})
                media_id = (parse_qs(urlsplit(self.path).query).get("id") or [""])[0]
                try:
                    return self.reply(200, service.media_peaks(media_id))
                except (OSError, subprocess.SubprocessError):
                    return self.reply(200, {"rate": 50, "peaks": []})
            if path == "/api/media":
                if self.headers.get("X-App-Token") != token:
                    return self.reply(403, {"error": "Invalid session."})
                return self.reply(200, {"items": service.list_media(), "output": service.settings["output"]})
            if path == "/api/state":
                if self.headers.get("X-App-Token") != token:
                    return self.reply(403, {"error": "Invalid session."})
                return self.reply(200, {**service.snapshot(), "version": __version__})
            names = {"/": ("index.html", "text/html; charset=utf-8"),
                     "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                     "/style.css": ("style.css", "text/css; charset=utf-8"),
                     "/editor": ("editor.html", "text/html; charset=utf-8"),
                     "/editor.js": ("editor.js", "text/javascript; charset=utf-8"),
                     "/editor.css": ("editor.css", "text/css; charset=utf-8")}
            if path not in names:
                return self.reply(404, {"error": "Not found."})
            name, mime = names[path]
            body = (assets / name).read_bytes()
            if path in ("/", "/editor"):
                body = body.replace(b"APP_SESSION_TOKEN", token.encode())
            self.reply(200, body, mime)

        def do_POST(self):
            if not self.trusted_host() or self.headers.get("X-App-Token") != token:
                return self.reply(403, {"error": "Invalid local session. Reload the app."})
            origin = self.headers.get("Origin")
            if origin and origin != f"http://127.0.0.1:{self.server.server_port}":
                return self.reply(403, {"error": "Invalid origin."})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length < 1 or length > 16384:
                    raise ValueError("Invalid request size.")
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise ValueError("Invalid request.")
                if self.path == "/api/download":
                    return self.reply(200, {"id": service.start(data)})
                if self.path == "/api/media/register":
                    return self.reply(200, service.register_media(data.get("path", "")))
                if self.path == "/api/media/pick":
                    return self.reply(200, {"item": service.pick_file(str(data.get("title") or "Choose a video")[:80])})
                if self.path == "/api/compose":
                    return self.reply(200, {"id": service.start_compose(data)})
                if self.path == "/api/category":
                    service.set_category(data.get("id"), data.get("category", ""))
                    return self.reply(200, {"ok": True})
                if self.path == "/api/categories":
                    service.edit_category(data.get("action"), data.get("name", ""), data.get("new_name", ""))
                    return self.reply(200, {"ok": True, "categories": service.categories})
                if self.path == "/api/cancel":
                    service.cancel(data.get("id"))
                elif self.path == "/api/open-folder":
                    service.open_folder(data.get("id"))
                else:
                    return self.reply(404, {"error": "Not found."})
                self.reply(200, {"ok": True})
            except subprocess.TimeoutExpired:
                self.reply(400, {"error": "The file picker timed out."})
            except (ValueError, OSError, TypeError) as error:
                self.reply(400, {"error": str(error)})

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.service = service
    return server


def already_running(port):
    try:
        with urlopen(f"http://127.0.0.1:{port}/", timeout=3) as page:
            return b"<title>YTDownloader</title>" in page.read(4096)
    except OSError:
        return False


def main():
    parser = argparse.ArgumentParser(description="YTDownloader — local interface for yt-dlp")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    try:
        server = create_server(args.port)
    except OSError as error:
        if already_running(args.port):
            print(f"YTDownloader is already running at http://127.0.0.1:{args.port}/")
            if not args.no_browser:
                webbrowser.open(f"http://127.0.0.1:{args.port}/")
            return
        parser.exit(1, f"Cannot start the local interface: {error}. Port {args.port} may be used by another app.\n")
    url = f"http://127.0.0.1:{server.server_port}"
    print(f"YTDownloader {__version__} • {url}\nPress Ctrl+C to close the app.", flush=True)
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.service.close()
        server.server_close()


if __name__ == "__main__":
    main()
