@echo off
rem First run after clone: build pi-web-client.exe, then open it. The exe installs and builds the rest.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.19 or later is required: https://nodejs.org & pause & exit /b 1)
node tools\build-exe.mjs || (pause & exit /b 1)
start "" pi-web-client.exe
