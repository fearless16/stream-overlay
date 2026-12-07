@echo off
title Start All - Overlay + YouTube + Twitch + Kick
cd /d "%~dp0"
echo Starting the overlay system and the Twitch/Kick relay...
call start-system.bat all
echo.
echo Going live: preflight, start OBS if needed, start the relay feed and the YouTube stream,
echo then wait until Twitch and Kick are receiving it.
node multistream\go-live.js
echo.
echo Stop everything with stop-all.bat
pause
