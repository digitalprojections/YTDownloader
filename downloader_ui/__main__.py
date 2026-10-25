"""Loopback-only HTTP face for yt-dlp. No third-party web framework required."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import threading
from urllib.parse import urlsplit
import webbrowser

from . import __version__
from .service import DownloadService, ROOT


def create_server(port=8765, data_dir=None):
    service = DownloadService(data_dir or ROOT / ".local-data")
    token = secrets.token_urlsafe(32)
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
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(payload)

        def trusted_host(self):
            return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

        def do_GET(self):
            if not self.trusted_host():
                return self.reply(403, {"error": "Invalid local host."})
            path = urlsplit(self.path).path
            if path == "/api/state":
                if self.headers.get("X-App-Token") != token:
                    return self.reply(403, {"error": "Invalid session."})
                return self.reply(200, {**service.snapshot(), "version": __version__})
            names = {"/": ("index.html", "text/html; charset=utf-8"),
                     "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                     "/style.css": ("style.css", "text/css; charset=utf-8")}
            if path not in names:
                return self.reply(404, {"error": "Not found."})
            name, mime = names[path]
            body = (assets / name).read_bytes()
            if path == "/":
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
                if self.path == "/api/cancel":
                    service.cancel(data.get("id"))
                elif self.path == "/api/open-folder":
                    service.open_folder(data.get("id"))
                else:
                    return self.reply(404, {"error": "Not found."})
                self.reply(200, {"ok": True})
            except (ValueError, OSError, TypeError) as error:
                self.reply(400, {"error": str(error)})

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.service = service
    return server


def main():
    parser = argparse.ArgumentParser(description="YTDownloader — local interface for yt-dlp")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    try:
        server = create_server(args.port)
    except OSError as error:
        parser.exit(1, f"Cannot start the local interface: {error}. Check whether it is already running.\n")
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
