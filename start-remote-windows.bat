@echo off
title DroidPlay Remote Host Server (5G/LTE Tunnel)

echo ======================================================
echo   Starting DroidPlay Remote Server (Outside 5G/LTE)...
echo ======================================================

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not installed.
    echo Please install LTS from https://nodejs.org and try again.
    pause
    exit /b 1
)

cd /d "%~dp0server"
if errorlevel 1 (
    echo [ERROR] Cannot find server folder: "%~dp0server"
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [1/2] Installing dependencies...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        pause
        exit /b 1
    )
)

echo [2/2] Opening secure HTTPS remote tunnel + PIN lock...
echo.
node src/remoteLauncher.js
pause
