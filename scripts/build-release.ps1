# Builds a portable Windows package others can use without installing anything:
#   dist/YTDownloader/                     (folder app: YTDownloader.exe + bin/ffmpeg + bin/deno)
#   dist/YTDownloader-Setup-<version>.exe  (installer: what most people should get)
#   dist/YTDownloader-<version>-win64.zip  (portable: unzip and run, no install)
# Requires Python 3.11+ (via the py launcher) and internet access for the first build.
param([string]$Python = '3.11', [switch]$RefreshTools)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # Invoke-WebRequest is very slow with the progress bar on.
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    $version = (Select-String -Path 'downloader_ui/__init__.py' -Pattern '__version__ = "(.+)"').Matches[0].Groups[1].Value
    $venv = '.tools/build-venv'
    $vendor = Join-Path $root '.tools/vendor'
    $work = Join-Path $root '.tools/build'
    $dist = Join-Path $root 'dist'
    $app = Join-Path $dist 'YTDownloader'

    Write-Host "== YTDownloader $version release build ==" -ForegroundColor Cyan
    if (-not (Test-Path "$venv/Scripts/python.exe")) {
        py "-$Python" -m venv $venv
        if ($LASTEXITCODE -ne 0) { throw "Python $Python is required (py -$Python)." }
    }
    & "$venv/Scripts/python.exe" -m pip install --quiet --upgrade pip pyinstaller 'yt-dlp[default]' faster-whisper
    if ($LASTEXITCODE -ne 0) { throw 'Installing build dependencies failed.' }

    # Bundled tools: FFmpeg (yt-dlp's patched builds) and Deno (JavaScript runtime yt-dlp uses for YouTube).
    New-Item -ItemType Directory -Force $vendor | Out-Null
    $tools = @(
        @{ Name = 'ffmpeg'; Url = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip' },
        @{ Name = 'deno';   Url = 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip' }
    )
    foreach ($tool in $tools) {
        $folder = Join-Path $vendor $tool.Name
        if ($RefreshTools -or -not (Test-Path $folder)) {
            Write-Host "Downloading $($tool.Name)…"
            $zip = Join-Path $vendor "$($tool.Name).zip"
            Invoke-WebRequest $tool.Url -OutFile $zip -UseBasicParsing
            if (Test-Path $folder) { Remove-Item $folder -Recurse -Force }
            Expand-Archive $zip -DestinationPath $folder -Force
            Remove-Item $zip
        }
    }

    Write-Host 'Packaging with PyInstaller…'
    if (Test-Path $app) { Remove-Item $app -Recurse -Force }
    & "$venv/Scripts/pyinstaller.exe" --noconfirm --clean --onedir --console --name YTDownloader `
        --distpath $dist --workpath $work --specpath $work --paths $root `
        --add-data "$root/downloader_ui/web;downloader_ui/web" `
        --hidden-import downloader_ui.transcribe `
        --hidden-import downloader_ui.react `
        --collect-submodules yt_dlp --collect-all yt_dlp_ejs `
        --collect-all faster_whisper --collect-all ctranslate2 `
        --exclude-module tkinter `
        "$root/packaging/launcher.py"
    if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed.' }

    $bin = New-Item -ItemType Directory -Force (Join-Path $app 'bin')
    Get-ChildItem (Join-Path $vendor 'ffmpeg') -Recurse -Include *.exe, *.dll |
        Where-Object { $_.Directory.Name -eq 'bin' -and $_.Name -ne 'ffplay.exe' } |
        Copy-Item -Destination $bin
    Get-ChildItem (Join-Path $vendor 'deno') -Recurse -Filter deno.exe | Copy-Item -Destination $bin
    Get-ChildItem (Join-Path $vendor 'ffmpeg') -Recurse -Filter LICENSE* | Select-Object -First 1 |
        Copy-Item -Destination (Join-Path $bin 'FFMPEG-LICENSE.txt')
    Copy-Item 'packaging/README-FIRST.txt' $app

    & (Join-Path $app 'YTDownloader.exe') --version
    if ($LASTEXITCODE -ne 0) { throw 'Built app failed its version check.' }
    & (Join-Path $app 'YTDownloader.exe') --yt-dlp --version
    if ($LASTEXITCODE -ne 0) { throw 'Bundled yt-dlp failed its version check.' }

    $zipPath = Join-Path $dist "YTDownloader-$version-win64.zip"
    if (Test-Path $zipPath) { Remove-Item $zipPath }
    Compress-Archive -Path $app -DestinationPath $zipPath -CompressionLevel Optimal
    $size = [math]::Round((Get-Item $zipPath).Length / 1MB)
    Write-Host "Portable zip: $zipPath ($size MB)" -ForegroundColor Green

    # Installer (Setup.exe) — needs Inno Setup 6: winget install JRSoftware.InnoSetup
    $iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
              "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($iscc) {
        Write-Host 'Building installer…'
        & $iscc /Q "/DAppVersion=$version" "/DSourceDir=$app" 'packaging/installer.iss'
        if ($LASTEXITCODE -ne 0) { throw 'Installer build failed.' }
        $setup = Join-Path $dist "YTDownloader-Setup-$version.exe"
        $size = [math]::Round((Get-Item $setup).Length / 1MB)
        Write-Host "Installer: $setup ($size MB)" -ForegroundColor Green
    } else {
        Write-Warning 'Inno Setup 6 not found, so only the zip was made. Install it with: winget install JRSoftware.InnoSetup'
    }
} finally { Pop-Location }
