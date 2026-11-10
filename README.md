# YTDownloader

Version **0.4.0** adds MP3 playback to the Python browser interface for the [yt-dlp Python application](https://github.com/yt-dlp/yt-dlp). Downloads run through yt-dlp itself. No Rust code is needed to launch or use the interface.

## Start on Windows

```powershell
./scripts/start-ui.ps1
```

The launcher uses the existing `.tools/venv` environment, starts the interface at **http://127.0.0.1:8765**, and opens your browser. It reuses the existing interface if already running. Stop the app with Ctrl+C in its terminal. Closing the browser alone does not stop an active download.

For first-time setup, run `./scripts/setup.ps1`. Python 3.11 or newer is recommended; the locally installed Python 3.10 works but yt-dlp warns that support is deprecated. FFmpeg must be on PATH to merge streams and extract MP3. Install Node.js or Deno for YouTube JavaScript extraction. This computer already has FFmpeg and Node.js.

## Download

1. Paste a YouTube video or playlist link.
2. Choose video, MP3 audio, or Subtitles · SRT. For subtitles, enter a language code such as en, ja, or uz (or all). Video quality applies only to video.
3. Enter the destination folder. Enable the playlist option to include the entire playlist.
4. Start the download and follow live progress and processing status.
5. For an MP3, click **Listen** in download history to play, pause, or seek. Each saved playlist track has its own Listen button. Older audio downloads work too.

The interface currently runs one download job at a time; yt-dlp handles playlist items. Settings and the latest 50 jobs are saved in ignored `.local-data` files. Interrupted downloads can be retried. Partial files are preserved for yt-dlp to resume. Completion requires a successful yt-dlp exit and at least one delivered file that exists on disk. A failed playlist may still leave completed individual files, which remain accessible.

Video uses MKV when streams need merging, retaining source codecs without re-encoding. Quality is a maximum height, not a guarantee that a resolution exists. Download only content you own or have permission to save. No browser cookies or credentials are read automatically.

The server listens only on `127.0.0.1`. API requests require a per-launch session token. Cross-origin mutations and arbitrary local file serving are blocked. The UI loads no remote fonts, analytics, or assets. yt-dlp contacts the provider for downloads.

## Verify

```powershell
./scripts/verify-ui.ps1
```

Runs Python unit and HTTP tests, a real offline yt-dlp/FFmpeg SRT conversion fixture (`scripts/verify-subtitles.py`), Python syntax checks, JavaScript syntax checks, and a version smoke check. Offline tests and live browser/download checks are separate.

Headless launch for development:

```powershell
./.tools/venv/Scripts/python.exe -m downloader_ui --no-browser
```

The previously created Rust CLI remains independent in `src/`, with its original `scripts/verify.ps1`. It is not used by the Python interface. To run the existing downloader directly:

```powershell
./.tools/venv/Scripts/python.exe -m yt_dlp "YOUTUBE_URL"
```

## SRT subtitle extraction

Select **Subtitles · SRT** to save timed subtitle text without downloading media. Available manual captions are preferred; automatic captions are included when available. FFmpeg converts captions to SRT. This extracts existing captions rather than transcribing speech. Missing captions show **Unavailable**; connection and conversion failures show **Failed**. Completed jobs list only existing SRT files and support Open folder and Download again.

The Rust CLI also supports subtitle extraction:

```powershell
./target/release/yt-downloader.exe --subtitles --sub-lang ja "YOUTUBE_URL"
```

The default subtitle language is English (`en`). `--sub-lang all` includes available languages and excludes live chat.
