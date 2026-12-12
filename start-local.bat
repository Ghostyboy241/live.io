@echo off
title live.io PC sunucusu
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js bulunamadi, winget ile kuruluyor...
  winget install -e --id OpenJS.NodeJS.LTS
  echo Kurulum bitti. Bu pencereyi kapatip start-local.bat dosyasini tekrar calistirin.
  pause
  exit /b
)
if not exist node_modules call npm install --omit=dev
if not exist cloudflared.exe (
  echo cloudflared indiriliyor, bir kerelik...
  powershell -NoProfile -Command "Invoke-WebRequest -UseBasicParsing -Uri https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe -OutFile cloudflared.exe"
)
echo.
echo Sunucu ve tunel baslatiliyor. Port acmaniza gerek yok.
echo Kapatmak icin bu pencereyi kapatin.
node host.js
pause
