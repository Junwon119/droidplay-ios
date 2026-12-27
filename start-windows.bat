@echo off
title DroidPlay Host Server (Windows)

echo ======================================================
echo   Starting DroidPlay Windows Host Server...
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

echo [2/2] Starting DroidPlay server...
echo (Click "Allow access" if Windows Firewall prompts)
echo.
node src/index.js
pause
