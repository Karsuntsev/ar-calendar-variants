@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  start "" "%~dp0site\january-classicism-offline.html"
  exit /b
)
node serve.mjs --open
pause
