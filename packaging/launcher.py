"""Entry point for the packaged YTDownloader.exe (PyInstaller).

The same executable doubles as the yt-dlp engine: the interface launches
`YTDownloader.exe --yt-dlp ...` for each download, because a frozen app has no
separate Python interpreter to run `python -m yt_dlp`.
`--transcribe ...` likewise runs the speech-to-text worker.
"""
import sys


def run_yt_dlp(argv):
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # Keep non-English titles intact through the pipe.
        except (AttributeError, ValueError):
            pass
    import yt_dlp
    sys.argv = ["yt-dlp", *argv]
    yt_dlp.main(argv)


def run_interface():
    from downloader_ui.__main__ import main
    try:
        main()
    except SystemExit as exit_:
        if exit_.code not in (0, None):
            input("\nPress Enter to close this window.")  # Double-clicked console would otherwise vanish.
        raise


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--yt-dlp":
        run_yt_dlp(sys.argv[2:])
    elif len(sys.argv) > 1 and sys.argv[1] == "--transcribe":
        from downloader_ui.transcribe import main as transcribe
        sys.exit(transcribe(sys.argv[2:]))
    elif len(sys.argv) > 1 and sys.argv[1] == "--react":
        from downloader_ui.react import main as react
        sys.exit(react(sys.argv[2:]))
    else:
        run_interface()
