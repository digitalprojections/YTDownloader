$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    cargo fmt --check
    if ($LASTEXITCODE -ne 0) { throw 'Formatting failed.' }
    cargo test
    if ($LASTEXITCODE -ne 0) { throw 'Tests failed.' }
    cargo clippy --all-targets -- -D warnings
    if ($LASTEXITCODE -ne 0) { throw 'Lint failed.' }
    cargo build --release
    if ($LASTEXITCODE -ne 0) { throw 'Release build failed.' }
    & ./target/release/yt-downloader.exe --version
    if ($LASTEXITCODE -ne 0) { throw 'Executable smoke test failed.' }
} finally { Pop-Location }
