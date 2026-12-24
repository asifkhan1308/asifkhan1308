# Installs FFmpeg for Reel Desk on Windows, using winget (built into Windows 10 1809+ and Windows 11).
# Run it yourself: right-click this file > "Run with PowerShell". It asks before installing anything.
# It installs the "Gyan.FFmpeg" full build (includes libx264, drawtext and libass, which Reel Desk needs).

$ErrorActionPreference = 'Stop'
Write-Host ''
Write-Host 'Reel Desk - FFmpeg setup' -ForegroundColor Cyan
Write-Host ''

$existing = Get-Command ffmpeg -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "FFmpeg is already installed: $($existing.Source)"
    Write-Host 'Start Reel Desk; if it reports a missing feature, install the full build below anyway.'
}

$winget = Get-Command winget -ErrorAction SilentlyContinue
if (-not $winget) {
    Write-Host 'winget was not found on this PC.' -ForegroundColor Yellow
    Write-Host 'Install "App Installer" from the Microsoft Store, or download a full FFmpeg build from'
    Write-Host 'https://www.gyan.dev/ffmpeg/builds/ (ffmpeg-release-full), unzip it, and add its bin folder to PATH.'
    Read-Host 'Press Enter to close'
    exit 1
}

Write-Host 'This will run:  winget install --id Gyan.FFmpeg --exact'
Write-Host 'winget downloads FFmpeg from its publisher and may ask you to accept its terms.'
$answer = Read-Host 'Install FFmpeg now? Type Y and press Enter to continue'
if ($answer -notmatch '^(y|yes)$') {
    Write-Host 'Nothing was installed.'
    Read-Host 'Press Enter to close'
    exit 0
}

& winget install --id Gyan.FFmpeg --exact --accept-package-agreements
$code = $LASTEXITCODE
Write-Host ''
if ($code -eq 0) {
    Write-Host 'FFmpeg installed.' -ForegroundColor Green
    Write-Host 'Close any open Reel Desk window, then start Reel Desk again so it sees the new PATH.'
} else {
    Write-Host "winget finished with code $code. If FFmpeg was already installed this is expected." -ForegroundColor Yellow
    Write-Host 'Otherwise see README.md > Troubleshooting.'
}
Read-Host 'Press Enter to close'
