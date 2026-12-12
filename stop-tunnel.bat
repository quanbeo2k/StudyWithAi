@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title StudyAI - Stop Cloudflare Tunnel

echo ========================================================
echo   STUDYAI - DUNG CLOUDFLARE QUICK TUNNEL
echo ========================================================
echo.

if not exist "tunnel.pid" (
  echo [THONG BAO] Khong tim thay file tunnel.pid.
  echo Tunnel cua StudyAI co the chua chay hoac da duoc dong bang Ctrl+C.
  pause
  exit /b 0
)

set /p TUNNEL_PID=<tunnel.pid
set TUNNEL_PID=%TUNNEL_PID: =%

if "%TUNNEL_PID%"=="" (
  del /q "tunnel.pid"
  echo [THONG BAO] File tunnel.pid rong, da don dep.
  pause
  exit /b 0
)

powershell -NoProfile -Command "$proc = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + %TUNNEL_PID%) -ErrorAction SilentlyContinue; if (-not $proc) { exit 2 }; if ($proc.Name -ieq 'cloudflared.exe') { exit 0 } else { exit 3 }"
set CHECK_RC=%errorlevel%

if "%CHECK_RC%"=="2" (
  del /q "tunnel.pid"
  echo [THONG BAO] Tien trinh tunnel PID %TUNNEL_PID% khong con hoat dong. Da xoa tunnel.pid.
  pause
  exit /b 0
)

if "%CHECK_RC%"=="3" (
  echo [CANH BAO] PID %TUNNEL_PID% khong phai cloudflared.exe. Khong dung de tranh anh huong ung dung khac.
  del /q "tunnel.pid"
  pause
  exit /b 1
)

echo Dang dung Cloudflare Tunnel cua StudyAI (PID %TUNNEL_PID%)...
taskkill /PID %TUNNEL_PID% /T /F >nul 2>&1
if errorlevel 1 (
  echo [LOI] Khong the dung PID %TUNNEL_PID%. Hay thu dong bang Ctrl+C.
  pause
  exit /b 1
)

del /q "tunnel.pid"
echo [OK] Da ngat ket noi Cloudflare Quick Tunnel an toan. May chu local van duoc giu nguyen.
pause
endlocal
