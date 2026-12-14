@echo off
setlocal
cd /d "%~dp0"
if not defined SHENGTU_DEMO_PORT set "SHENGTU_DEMO_PORT=18772"
echo Keep this window open while using ShengTu.
"%~dp0node.exe" "%~dp0server.mjs" --open
if errorlevel 1 pause
