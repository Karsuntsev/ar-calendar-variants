@echo off
cd /d "%~dp0"
if not exist ".calendar-private\editor-auth.json" (
  node setup-editor-password.mjs
  if errorlevel 1 exit /b 1
)
node serve.mjs --open --editor
pause
