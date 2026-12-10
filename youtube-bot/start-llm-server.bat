@echo off
title Greeting LLM (Gemma 4 E2B)
rem The bot's own server on 8080, separate from llama-swap (8081) so a greeting never
rem unloads a big model. "--device none" runs it on the CPU and leaves the GPU to OBS.
curl -s -f -o nul http://127.0.0.1:8080/health && (echo LLM server is already running on port 8080. & exit /b 0)
echo Starting Gemma 4 E2B LLM Server...
"C:\Users\user\llama.cpp\llama-server.exe" -m "C:\Users\user\models\gemma-4-e2b\gemma-4-E2B-it-Q4_K_M.gguf" -c 2048 --port 8080 --host 127.0.0.1 --device none
pause
