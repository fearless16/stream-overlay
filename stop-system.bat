@echo off
title Cricket Overlay - System Stop
cd /d "%~dp0"
rem A relay killed mid-stream cannot switch the overlay back, so do it first while the chat bridge is up.
powershell -NoProfile -Command "if (Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'multistream.index' }) { exit 1 }"
if errorlevel 1 node multistream\overlay-notify.js off
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'guardian|live-score-poller|yt-chat-server|youtube-bot\\bot|cyber-monitor|multistream.index|start-multistream-obs' } | ForEach-Object { Write-Host ('Killing PID ' + $_.ProcessId); Stop-Process -Id $_.ProcessId -Force }"
echo.
echo  Guardians + poller + chat server + bot + monitor + multistream relay stopped.
echo  Use stop-all.bat to also stop the OBS feed and YouTube stream first, so the relays end cleanly.
