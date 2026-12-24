@echo off
rem Reel Desk launcher for Windows. Starts the local app and opens your browser.
rem It never downloads or installs anything. Extra arguments are passed to app.py (for example --check).
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "PYEXE="
where py >nul 2>&1 && set "PYEXE=py -3"
if not defined PYEXE where python >nul 2>&1 && set "PYEXE=python"
if not defined PYEXE (
  echo Python 3.10 or newer is needed and was not found.
  echo Install it from https://www.python.org/downloads/windows/ ^(tick "Add python.exe to PATH"^), then run this again.
  goto :end
)
%PYEXE% -c "import sys; raise SystemExit(sys.version_info < (3, 10))" >nul 2>&1
if errorlevel 1 (
  echo Reel Desk needs Python 3.10 or newer. Your Python is older:
  %PYEXE% --version
  goto :end
)
if "%~1"=="" (
  where ffmpeg >nul 2>&1
  if errorlevel 1 if not defined FFMPEG (
    echo FFmpeg was not found. Reel Desk will open and show what is missing.
    echo To install it, double-click Install-FFmpeg.bat ^(it asks first^), then start Reel Desk again.
    echo.
  )
)
%PYEXE% app.py %*
if errorlevel 1 echo Reel Desk stopped with an error. See README.md, section "Troubleshooting".
:end
echo.
pause
