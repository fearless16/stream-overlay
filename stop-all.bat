@echo off
title Stop All - Overlay + YouTube + Twitch + Kick
cd /d "%~dp0"
echo Stopping the relay feed and the YouTube stream in OBS...
node multistream\go-live.js --stop
echo.
call stop-system.bat
echo.
pause
