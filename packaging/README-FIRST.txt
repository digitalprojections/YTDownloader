YTDownloader — save YouTube videos, MP3 audio, subtitles, and transcripts
=========================================================================

START
  1. Unzip this folder anywhere (for example, Documents). Don't run it from inside the zip.
  2. Double-click YTDownloader.exe.
  3. Your browser opens the app at http://127.0.0.1:8765. Keep the black window open
     while you use it; close that window to quit.

  Windows may show "Windows protected your PC" the first time, because this app isn't
  signed by a publisher. Click "More info", then "Run anyway".

WHAT IT DOES
  - Video, MP3 audio, or existing subtitles (SRT) from YouTube links and playlists.
  - Transcribe: turns speech into SRT + TXT, even when a video has no captions. Works with
    YouTube links or a video/audio file on your computer (Shift + right-click the file in
    File Explorer, choose "Copy as path", and paste it). The first transcription at each
    accuracy level downloads a speech model once (about 150 MB to 1.6 GB), then works offline.

WHERE THINGS GO
  Downloads:  Downloads\YTDownloader (change it in the app)
  Settings, history, speech models:  %LOCALAPPDATA%\YTDownloader

Everything runs on your computer. No account, no tracking.
Download only content you own or have permission to save.

If YouTube downloads suddenly stop working, YouTube probably changed something: get the
newest version of YTDownloader.

Includes yt-dlp (Unlicense), FFmpeg (GPL; see bin\FFMPEG-LICENSE.txt), Deno (MIT),
and faster-whisper / OpenAI Whisper models (MIT).
