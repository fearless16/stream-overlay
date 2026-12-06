@echo off
title Cricket Dual-Format - Daily Start
cd /d "%~dp0"

echo.
echo ===================================================
echo   Cricket Dual-Format: horizontal + portrait
echo ===================================================
echo.
echo This starts windows only. It does NOT start a stream.
echo Going live is still: control page Arm + Confirm, then Studio Go live.
echo.

echo [1/4] Chat bridge (serves the portrait feed on 8767)...
netstat -ano | findstr /R /C:":8767 .*LISTENING" >nul
if errorlevel 1 (
    start "Chat Server (guardian.js)" cmd /k "node guardian.js"
    echo       started in its own window.
) else (
    echo       already running. Not starting a second copy.
)

echo [2/4] Portrait OBS (WebSocket 4456)...
netstat -ano | findstr /R /C:":4456 .*LISTENING" >nul
if not errorlevel 1 (
    echo       already running.
    goto step3
)
rem Port 4456 only opens some seconds after OBS starts, so also look for the OBS process itself.
powershell -NoProfile -Command "if (Get-CimInstance Win32_Process -Filter \"Name='obs64.exe'\" | Where-Object { $_.CommandLine -like '*Cricket Portrait*' }) { exit 0 } else { exit 1 }"
if not errorlevel 1 (
    echo       Portrait OBS is already starting, but 4456 is not up yet. Not launching a second copy.
    echo       Wait until 4456 is listening, then check its active scene.
    goto step3
)
node dual-format\setup.cjs launch
if errorlevel 1 (
    echo       FAILED to launch portrait OBS. Read the message above.
    goto step3
)
echo       launched. Check its active scene before arming.
:step3

echo [3/4] Horizontal OBS (WebSocket 4455)...
netstat -ano | findstr /R /C:":4455 .*LISTENING" >nul
if errorlevel 1 (
    echo       NOT running. Open horizontal OBS with your normal shortcut, then continue.
) else (
    echo       running.
)

echo [4/4] Control page (127.0.0.1:8768)...
netstat -ano | findstr /R /C:":8768 .*LISTENING" >nul
if not errorlevel 1 (
    echo       already running.
) else (
    start "Dual Control (npm run dual-live)" cmd /k "npm run dual-live"
    echo       started in its own window. Waiting up to 15 s for it to listen...
)
set "WAITED=0"
:wait_control
netstat -ano | findstr /R /C:":8768 .*LISTENING" >nul
if not errorlevel 1 goto control_up
if %WAITED% GEQ 15 goto control_timeout
set /a WAITED+=1
ping -n 2 127.0.0.1 >nul
goto wait_control
:control_up
echo       listening on 8768. Opening the page.
start "" http://127.0.0.1:8768/
goto summary
:control_timeout
echo       NOT listening after 15 s. Page not opened. Read the Dual Control window for the error.
:summary

echo.
echo ===================================================
echo  Next, by hand:
echo   1. Confirm horizontal OBS is open and not streaming, and portrait OBS is on the scene you want.
echo   2. Control page: wait for horizontal to show Healthy, then Arm: go live both feeds, then Confirm within 20 s.
echo   3. YouTube Studio: click Go live on each event once its preview shows the feed.
echo   4. To end: Arm: stop both feeds, then Confirm. End both events in Studio.
echo ===================================================
echo.
pause
