@echo off
rem Optional: installs the faster-whisper Python package so Reel Desk can transcribe speech on this PC.
rem Run it yourself. It asks first. Speech models are downloaded later, inside Reel Desk, only when you press "Download".
setlocal
cd /d "%~dp0"
set "PYEXE="
where py >nul 2>&1 && set "PYEXE=py -3"
if not defined PYEXE where python >nul 2>&1 && set "PYEXE=python"
if not defined PYEXE ( echo Python was not found. Install Python 3.10 or newer first. & goto :end )
echo This installs the open-source "faster-whisper" package ^(about 100 MB with its dependencies^) for your user account:
echo   %PYEXE% -m pip install --user --upgrade faster-whisper
set /p ANSWER=Continue? Type Y and press Enter: 
if /i not "%ANSWER%"=="Y" ( echo Nothing was installed. & goto :end )
%PYEXE% -m pip install --user --upgrade faster-whisper
if errorlevel 1 ( echo The install did not finish. Check your internet connection and try again. & goto :end )
echo.
echo Done. Restart Reel Desk; the Transcript tab now offers local transcription.
:end
echo.
pause
