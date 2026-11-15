$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    if (-not (Test-Path '.tools/venv/Scripts/python.exe')) {
        python -m venv .tools/venv
        if ($LASTEXITCODE -ne 0) { throw 'Python virtual environment creation failed.' }
    }
    & ./.tools/venv/Scripts/python.exe -m pip install --upgrade 'yt-dlp[default]'
    if ($LASTEXITCODE -ne 0) { throw 'yt-dlp installation failed.' }
    & ./.tools/venv/Scripts/python.exe -m pip install --upgrade faster-whisper
    if ($LASTEXITCODE -ne 0) { throw 'Transcriber (faster-whisper) installation failed.' }
    & ./.tools/venv/Scripts/yt-dlp.exe --version
    if ($LASTEXITCODE -ne 0) { throw 'yt-dlp verification failed.' }
    if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { Write-Warning 'Install FFmpeg and add it to PATH for merged video and MP3 audio.' }
} finally { Pop-Location }
