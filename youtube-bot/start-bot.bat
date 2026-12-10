@echo off
title YouTube Chatbot
cd /d "%~dp0"

echo Starting the greeting AI model...
start "Greeting LLM (Gemma 4 E2B)" cmd /c "%~dp0start-llm-server.bat"

echo Running pre-flight health check...
node health_check.js
if %errorlevel% neq 0 (
    echo.
    echo HEALTH CHECK FAILED. Please fix the errors above before continuing.
    pause
    exit /b %errorlevel%
)

echo Starting Custom YouTube Chatbot...
node bot.js
pause
