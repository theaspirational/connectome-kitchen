@echo off
if not exist "%~dp0install.ps1" (echo Extract the whole zip first: right click it, Extract All. Then run Install from the new folder.& pause & exit /b 1)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
echo.
pause
