@echo off
title Cricket Overlay - System Start
cd /d "%~dp0"

echo.
echo ===================================================
echo   Cricket Overlay System Starter
echo ===================================================
echo.
rem "start-system.bat all" (used by start-all.bat) skips the question and leaves the
rem OBS feed to multistream\go-live.js, which start-all.bat runs next.
set "multistream_choice="
set "start_all="
if /i "%~1"=="all" (
    set "multistream_choice=y"
    set "start_all=y"
) else (
    echo Do you want to start Multi-Stream Twitch/Kick? y/n
    set /p multistream_choice="> "
)

echo.
echo [INFO] Opening Stream Check (mic, camera, OBS, chat bot) at http://127.0.0.1:8769 ...
start "Stream Check" cmd /k "node cyber-monitor.js"

if /i "%multistream_choice%"=="y" (
    echo [INFO] Starting MultiStream Manager...
    start "MultiStream Manager" cmd /k "npm run multistream"
    if not defined start_all (
        echo [INFO] Launching OBS Multistream trigger...
        start "OBS Multistream Trigger" cmd /c "node start-multistream-obs.js"
    )
)

echo [INFO] Starting Guardians...
start "Chat Server (guardian.js)" cmd /k "node guardian.js"
start "Score Poller (guardian-score.js)" cmd /k "node guardian-score.js"
start "Hockey Poller (hockey-guardian.js)" cmd /k "node hockey-guardian.js"
start "Greeting LLM (Gemma 4 E2B)" cmd /c youtube-bot\start-llm-server.bat
start "YouTube Sentinel Bot" cmd /k "node youtube-bot\bot.js"

echo.
echo  All guardians started in their own windows:
echo   - Stream Check  (http://127.0.0.1:8769)
echo   - Chat Server   (yt-chat-server.js,  WS 8765/8766)
echo   - Score Poller  (live-score-poller.js)
echo   - Hockey Poller (hockey-score-poller.js, WS 8790)
echo   - YouTube Sentinel Bot (youtube-bot/bot.js)
echo   - Greeting LLM  (Gemma 4 E2B, port 8080)
if /i "%multistream_choice%"=="y" (
    echo   - MultiStream Manager ^(Twitch, Kick, etc.^)
    if not defined start_all echo   - OBS Auto-Start Trigger ^(Waiting for OBS^)
)
echo.
echo  OBS apne shortcut se launch karo (obs64.exe --use-fake-ui-for-media-stream).
echo  Band karne ke liye windows band karo ya stop-system.bat chalay.
