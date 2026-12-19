# YTDownloader

Version **0.7.0** adds the visual **Reaction editor** and **categories** for the downloads list. 0.6.0 added React mode. 0.5.0 added local speech-to-text transcription and a portable Windows build you can share. It is the Python browser interface for the [yt-dlp Python application](https://github.com/yt-dlp/yt-dlp). Downloads run through yt-dlp itself. No Rust code is needed to launch or use the interface.

## Share it with others (portable Windows build)

```powershell
./scripts/build-release.ps1
```

This produces two files in `dist/`:

- **`YTDownloader-Setup-0.7.0.exe`** — the installer, and what most people should get. Double-click, click Install, done: no admin rights, Start Menu and desktop shortcuts, opens the app at the end, and uninstalls from Windows Settings → Apps (optionally removing settings and speech models too). Needs [Inno Setup 6](https://jrsoftware.org/isinfo.php) on the build machine (`winget install JRSoftware.InnoSetup`).
- **`YTDownloader-0.7.0-win64.zip`** — portable version: unzip and double-click `YTDownloader.exe`, no install.

Nothing else needs installing for either: Python, yt-dlp, the Whisper transcriber, FFmpeg, and Deno (the JavaScript runtime yt-dlp needs for YouTube) are bundled. `packaging/README-FIRST.txt` is included for them.

- The packaged app keeps settings, history, and speech models in `%LOCALAPPDATA%\YTDownloader`. Downloads go to `Downloads\YTDownloader` by default.
- The first build downloads FFmpeg and Deno into `.tools/vendor`. Pass `-RefreshTools` to fetch newer copies.
- YouTube changes often. Rebuild every few weeks so the bundled yt-dlp stays current.
- The exe is unsigned, so Windows SmartScreen shows "More info → Run anyway" the first time.
- Transcription in the shared build runs on the CPU. GPU acceleration needs the NVIDIA CUDA 12 / cuDNN 9 libraries, which are too large to bundle.

## Start on Windows (development)

```powershell
./scripts/start-ui.ps1
```

The launcher uses the existing `.tools/venv` environment, starts the interface at **http://127.0.0.1:8765**, and opens your browser. It reuses the existing interface if already running. Stop the app with Ctrl+C in its terminal. Closing the browser alone does not stop an active download.

For first-time setup, run `./scripts/setup.ps1`. Python 3.11 or newer is recommended; the locally installed Python 3.10 works but yt-dlp warns that support is deprecated. FFmpeg must be on PATH to merge streams and extract MP3. Install Node.js or Deno for YouTube JavaScript extraction. This computer already has FFmpeg and Node.js.

## Download

1. Paste a YouTube video or playlist link.
2. Choose video, MP3 audio, Subtitles · SRT, or Transcribe. For subtitles, enter a language code such as en, ja, or uz (or all). Video quality applies only to video.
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

## Transcribe speech

Select **Transcribe** to turn speech into a timed `.srt` and a plain `.txt`, even for videos without captions. The source can be a YouTube link (the best audio stream is fetched to a temporary folder and deleted afterwards) or the full path of a local video/audio file. In File Explorer, Shift + right-click the file → *Copy as path*, then paste it. Surrounding quotes are accepted.

- **Spoken language:** `auto` detects it, or enter a code such as `en`, `ja`, `uz` for better accuracy.
- **Accuracy:** Fast (`base`), Balanced (`small`, the default) or Most accurate (`large-v3-turbo`). Each model downloads once on first use into the app's data folder.
- Runs on the GPU when an NVIDIA card and the CUDA 12 / cuDNN 9 libraries are available (`pip install nvidia-cublas-cu12 "nvidia-cudnn-cu12>=9,<10"` into the venv). Otherwise it uses the CPU.
- Existing transcripts are never overwritten. A new copy is saved as `name (2).srt`.

This uses [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (OpenAI Whisper models) locally. No audio leaves your computer.

## SRT subtitle extraction

Select **Subtitles · SRT** to save timed subtitle text without downloading media. Available manual captions are preferred; automatic captions are included when available. FFmpeg converts captions to SRT. This extracts existing captions rather than transcribing speech. Missing captions show **Unavailable**; connection and conversion failures show **Failed**. Completed jobs list only existing SRT files and support Open folder and Download again.

The Rust CLI also supports subtitle extraction:

```powershell
./target/release/yt-downloader.exe --subtitles --sub-lang ja "YOUTUBE_URL"
```

The default subtitle language is English (`en`). `--sub-lang all` includes available languages and excludes live chat.

## Reaction videos (React mode)

Choose **React**, put the video you are reacting to in the first field and your reaction recording in the second. Each can be a YouTube link or a file path on this computer. The app downloads any YouTube sources (up to the chosen quality, Best = 1080p), then FFmpeg combines both into `<main clip> - reaction.mp4`, as long as the main clip:

- **Layout**: reaction in a corner (picture-in-picture with a white border, size 20–50% of the width), side by side 1920×1080, or stacked 1080×1920 for Shorts / Reels / TikTok.
- **Sound**: *Both · duck clip* (default) lowers the main clip whenever the reactor talks; or both equal, main clip only, reaction only.
- **Reaction starts at**: seconds into the main clip where the reaction begins, to line up a recording started early.

Encoding uses NVIDIA NVENC when available and falls back to x264. **▶ Watch** plays the result in the app. The worker can also be run directly: `python -m downloader_ui.react --main A --reaction B --output FOLDER --layout pip|side|stack --audio duck|mix|main|reaction --offset 0`.

## Reaction editor (`/editor`)

Open **Reaction editor** in the sidebar. Load the **target** (the clip you react to) and the **influencer** (your reaction) with Browse…, a pasted path, a YouTube link (downloaded first), or the T / I buttons next to your downloaded videos.

- **Canvas**: 16:9, 9:16, 1:1, 4:5 or 4K. Both clips show live on it.
- **Arrange**: drag to move (snaps to edges, centers and the other clip), corners resize, side handles crop, Shift+drag moves the picture inside its box, arrow keys nudge. Fill box / Whole picture, border, bring to front / send back, exact X/Y/W/H. One-click layouts: corners, side by side, stacked, reaction on top, reaction full screen, swap.
- **Timeline** (each track can hold many clips): audio waveforms for lining up the reaction. Click a clip to select it; drag it to move; drag its edges to trim or **extend** (past the end of the file the last frame is held, shown striped). **S** splits at the playhead (Shift+S both tracks), **R** (⇄ Reverse) plays the selected clip backwards in place, with reversed sound in the render (the preview steps it backwards silently), **Delete** leaves a gap, **Shift+Delete** (Ripple delete) removes that stretch from both tracks so everything after stays in sync, **Ctrl+X / C / V / D** cut, copy, paste at the playhead (over what is there) and duplicate, **Ctrl+Z / Ctrl+Shift+Z** undo and redo. The selected clip's start / in / out can be typed exactly; `[` / `]` trim it to the playhead; `,` / `.` move it one frame. Ctrl + wheel zooms, the wheel scrolls, Fit shows everything; Snap (hold Alt to drag freely). Per-track **M**ute, hide (👁) and lock (🔒), also used by the render. Alt+←/→ steps one frame, J/K/L = back 1 s / play-pause / forward 1 s.
- **Sound**: volume per clip, and lowering the target while you talk (in the render).
- **Render video** writes `<target> - reaction.mp4` (NVENC when available) and shows Watch / Open folder. The work in progress is kept in the browser between sessions.

## Categories

Above the downloads list: type tabs (All, Videos, Audio, Subtitles, Transcripts, Reactions) and your own categories. Pick a category when starting a job (form or editor) or change it on any item; ⋯ renames or deletes a category. Categories are labels saved in `categories.json`/`history.json`; files are not moved.
