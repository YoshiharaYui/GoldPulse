@echo off
setlocal
cd /d "%~dp0"
set "NO_BROWSER="
if /i "%~1"=="--no-browser" set "NO_BROWSER=1"

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js 20+ was not found in PATH.
    echo Install Node.js from https://nodejs.org/ and try again.
    pause
    exit /b 1
)

curl.exe -s -f --max-time 2 -o NUL http://127.0.0.1:4173/api/health
if not errorlevel 1 (
    echo GoldPulse is already running.
    if not defined NO_BROWSER (
        echo Opening http://127.0.0.1:4173 ...
        start "" http://127.0.0.1:4173
    )
    exit /b 0
)

echo Starting GoldPulse...
echo URL: http://127.0.0.1:4173
if not defined NO_BROWSER start "" /b cmd /c "%SystemRoot%\System32\PING.EXE -n 3 127.0.0.1 >nul & start http://127.0.0.1:4173"
node server.js
pause