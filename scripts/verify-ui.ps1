$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    & ./.tools/venv/Scripts/python.exe -m unittest discover -s tests -p 'test_*.py' -v
    if ($LASTEXITCODE -ne 0) { throw 'Python UI tests failed.' }
    & ./.tools/venv/Scripts/python.exe scripts/verify-subtitles.py
    if ($LASTEXITCODE -ne 0) { throw 'SRT conversion verification failed.' }
    & ./.tools/venv/Scripts/python.exe -m compileall -q downloader_ui
    if ($LASTEXITCODE -ne 0) { throw 'Python syntax checks failed.' }
    node --check downloader_ui/web/app.js
    if ($LASTEXITCODE -ne 0) { throw 'JavaScript syntax checks failed.' }
    & ./.tools/venv/Scripts/python.exe -m downloader_ui --version
} finally { Pop-Location }
