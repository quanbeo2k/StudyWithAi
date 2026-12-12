@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title StudyAI - Cloudflare Quick Tunnel

echo ========================================================
echo   STUDYAI - KHOI DONG CLOUDFLARE QUICK TUNNEL
echo ========================================================
echo.

where cloudflared >nul 2>&1
if errorlevel 1 (
  echo [LOI] Chua tim thay cong cu "cloudflared" tren may tinh.
  echo.
  echo Cach cai dat nhanh tren Windows ^(mo PowerShell hoac CMD va chay^):
  echo   winget install Cloudflare.cloudflared
  echo.
  echo Hoac tai truc tiep file cai dat tu Cloudflare:
  echo   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
  echo.
  echo Sau khi cai xong, hay mo lai cua so nay va chay start-tunnel.bat.
  pause
  exit /b 1
)

set "DISPLAY_PORT=3000"
if not "%PORT%"=="" set "DISPLAY_PORT=%PORT%"
if exist ".env" (
  for /f "usebackq tokens=1,2 delims==" %%A in (".env") do (
    if /i "%%A"=="PORT" (
      set "RAW_PORT=%%~B"
      set "RAW_PORT=!RAW_PORT:"=!"
      set "RAW_PORT=!RAW_PORT: =!"
      if not "!RAW_PORT!"=="" set "DISPLAY_PORT=!RAW_PORT!"
    )
  )
)

rem Kiem tra tunnel do StudyAI quan ly da chay chua (tranh chay trung lap)
if exist "tunnel.pid" (
  set /p EXISTING_TPID=<tunnel.pid
  set EXISTING_TPID=!EXISTING_TPID: =!
  if not "!EXISTING_TPID!"=="" (
    tasklist /FI "PID eq !EXISTING_TPID!" /NH 2>nul | findstr /I "cloudflared.exe" >nul
    if not errorlevel 1 (
      echo [THONG BAO] Cloudflare Quick Tunnel cho StudyAI dang chay roi ^(PID !EXISTING_TPID!^).
      echo Khong khoi dong them tunnel trung lap. Hay xem URL tai cua so tunnel dang mo.
      pause
      exit /b 0
    )
  )
  del /q "tunnel.pid" 2>nul
)

rem Kiem tra server local StudyAI da mo cong DISPLAY_PORT chua
powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', %DISPLAY_PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo [LOI] Chua thay may chu StudyAI dang chay tai http://localhost:%DISPLAY_PORT%.
  echo Vui long chay start-server.bat truoc khi khoi dong Cloudflare Quick Tunnel.
  pause
  exit /b 1
)

echo Dang mo Cloudflare Quick Tunnel toi http://localhost:%DISPLAY_PORT% ...
echo Hay cho vai giay de Cloudflare cap duong dan HTTPS cong khai ^(*.trycloudflare.com^).
echo Luu y: Moi lan chay lai Quick Tunnel, Cloudflare se tao mot URL moi.
echo Nhan Ctrl+C trong cua so nay hoac chay stop-tunnel.bat de ngat ket noi Internet.
echo ========================================================
echo.

powershell -NoProfile -Command "$p = Start-Process -FilePath 'cloudflared' -ArgumentList 'tunnel','--url','http://localhost:%DISPLAY_PORT%' -NoNewWindow -PassThru; Set-Content -Path 'tunnel.pid' -Value $p.Id -Encoding ASCII; $p.WaitForExit(); exit $p.ExitCode"
set EXIT_CODE=%errorlevel%

if exist "tunnel.pid" del /q "tunnel.pid"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [LOI] Cloudflare Tunnel da dung voi ma loi %EXIT_CODE% ^(kiem tra mang Internet hoac tuong lua^).
  pause
  exit /b %EXIT_CODE%
)

endlocal
