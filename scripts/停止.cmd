@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-hmi-tauri.ps1" -Stop
if errorlevel 1 pause
