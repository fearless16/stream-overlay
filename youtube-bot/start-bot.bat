@echo off
title YouTube Chatbot
cd /d "%~dp0"

echo Starting the greeting AI model...
start "Greeting LLM (Gemma 4 E2B)" cmd /c "%~dp0start-llm-server.bat"

echo Starting the chat bot...
rem Full path on purpose: stop-system.bat finds the bot by "youtube-bot\bot" in its command line.
node "%~dp0bot.js"
pause
