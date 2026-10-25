param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    $listener = Get-NetTCPConnection -State Listen -LocalPort 8765 -ErrorAction SilentlyContinue
    if ($listener) {
        try {
            $page = Invoke-WebRequest 'http://127.0.0.1:8765/' -UseBasicParsing
            if ($page.Content -match '<title>YTDownloader</title>') {
                if (-not $NoBrowser) { Start-Process 'http://127.0.0.1:8765/' }
                Write-Host 'YTDownloader is already running at http://127.0.0.1:8765/'
                return
            }
        } catch { }
        throw 'Port 8765 is in use by another application. Close it before starting YTDownloader.'
    }
    if (-not (Test-Path '.tools/venv/Scripts/python.exe')) { & ./scripts/setup.ps1 }
    $uiArgs = @('-m', 'downloader_ui')
    if ($NoBrowser) { $uiArgs += '--no-browser' }
    & ./.tools/venv/Scripts/python.exe @uiArgs
    if ($LASTEXITCODE -ne 0) { throw 'YTDownloader could not start.' }
} finally { Pop-Location }
