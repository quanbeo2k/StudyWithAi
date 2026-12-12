@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title StudyAI - Stop Server

echo ========================================================
echo   STUDYAI - DUNG MAY CHU LOCAL
echo ========================================================
echo.

if not exist "server.pid" (
  echo [THONG BAO] Khong tim thay file server.pid.
  echo Server StudyAI co the chua chay hoac da duoc dong bang Ctrl+C.
  pause
  exit /b 0
)

set /p SERVER_PID=<server.pid
set SERVER_PID=%SERVER_PID: =%

if "%SERVER_PID%"=="" (
  del /q "server.pid"
  echo [THONG BAO] File server.pid rong, da don dep.
  pause
  exit /b 0
)

powershell -NoProfile -Command "$proc = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + %SERVER_PID%) -ErrorAction SilentlyContinue; if (-not $proc) { exit 2 }; if ($proc.Name -ieq 'node.exe' -and ($proc.CommandLine -like '*server.ts*' -or [string]::IsNullOrEmpty($proc.CommandLine))) { exit 0 } else { exit 3 }"
set CHECK_RC=%errorlevel%

if "%CHECK_RC%"=="2" (
  del /q "server.pid"
  echo [THONG BAO] Tien trinh PID %SERVER_PID% khong con hoat dong. Da don dep server.pid.
  pause
  exit /b 0
)

if "%CHECK_RC%"=="3" (
  echo [CANH BAO] PID %SERVER_PID% trong server.pid khong phai tien trinh StudyAI server. Khong dung de tranh tat nham ung dung khac.
  del /q "server.pid"
  pause
  exit /b 1
)

echo Dang dung tien trinh StudyAI Server (PID %SERVER_PID%)...
taskkill /PID %SERVER_PID% /T /F >nul 2>&1
if errorlevel 1 (
  echo [LOI] Khong the dung PID %SERVER_PID%. Hay thu chay voi quyen Administrator hoac dung Ctrl+C.
  pause
  exit /b 1
)

del /q "server.pid"
echo [OK] Da dung server StudyAI an toan.
pause
endlocal
