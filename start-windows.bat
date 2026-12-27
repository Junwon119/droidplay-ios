@echo off
chcp 65001 >nul
title DroidPlay Host Server (Windows)

echo ======================================================
echo   DroidPlay Windows 호스트 서버 시작 중...
echo ======================================================

where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [오류] Node.js가 설치되어 있지 않습니다.
    echo https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요.
    pause
    exit /b 1
)

cd /d "%~dp0server"

if not exist "node_modules" (
    echo [1/2] 필요한 패키지를 설치합니다...
    call npm install --no-audit --no-fund
    if %errorlevel% neq 0 (
        echo [오류] npm install 실패
        pause
        exit /b 1
    )
)

echo [2/2] DroidPlay 서버를 실행합니다...
echo (방화벽 팝업이 뜨면 "액세스 허용"을 눌러 주세요)
echo.
node src/index.js
pause
