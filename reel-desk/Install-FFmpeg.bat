@echo off
rem Double-click to install FFmpeg for Reel Desk (runs Install-FFmpeg.ps1, which asks before installing anything).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-FFmpeg.ps1"
