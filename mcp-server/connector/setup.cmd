@echo off
setlocal
chcp 65001 >nul
set "NODE_EXE=node.exe"
if exist "%~dp0node.exe" set "NODE_EXE=%~dp0node.exe"
"%NODE_EXE%" "%~dp0connector.mjs" --setup "%~1"
if errorlevel 1 goto finish
echo.
choice /c JTS /m "Copy JSON (J), TOML (T), or skip (S)"
if errorlevel 3 goto finish
if errorlevel 2 goto toml
powershell.exe -NoProfile -NonInteractive -Command "Set-Clipboard -Value (Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'richkobe Bookmarks\Connector\client.json') -Raw -Encoding UTF8)"
goto finish
:toml
powershell.exe -NoProfile -NonInteractive -Command "Set-Clipboard -Value (Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'richkobe Bookmarks\Connector\client.toml') -Raw -Encoding UTF8)"
:finish
pause
