@echo off
title live.io local server
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js bulunamadi, winget ile kuruluyor...
  winget install -e --id OpenJS.NodeJS.LTS
  echo Kurulum bitti. Bu pencereyi kapatip start-local.bat dosyasini tekrar calistirin.
  pause
  exit /b
)
cd /d "%~dp0"
if not exist node_modules call npm install --omit=dev
echo.
echo live.io sunucusu ws://localhost:8080 adresinde calisiyor.
echo Kapatmak icin bu pencereyi kapatin.
node server.js
pause
