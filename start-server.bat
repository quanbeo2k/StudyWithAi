@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title StudyAI - Self-Host Production Server

echo ========================================================
echo   STUDYAI - KHOI DONG MAY CHU LOCAL TREN WINDOWS
echo ========================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [LOI] Khong tim thay Node.js tren may tinh.
  echo Vui long cai dat Node.js v22 LTS tro len tai: https://nodejs.org/
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [LOI] Khong tim thay npm tren may tinh.
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODE_VER=%%v
echo [OK] Node.js phien ban: %NODE_VER%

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

rem 1. Kiem tra xem StudyAI server do script quan ly da dang chay chua
if exist "server.pid" (
  set /p EXISTING_PID=<server.pid
  set EXISTING_PID=!EXISTING_PID: =!
  if not "!EXISTING_PID!"=="" (
    tasklist /FI "PID eq !EXISTING_PID!" /NH 2>nul | findstr /I "node.exe" >nul
    if not errorlevel 1 (
      echo [THONG BAO] May chu StudyAI dang chay roi (PID !EXISTING_PID!).
      echo   - Truy cap: http://localhost:!DISPLAY_PORT!
      echo   - Khong khoi dong them tien trinh trung lap.
      pause
      exit /b 0
    )
  )
  del /q "server.pid" 2>nul
)

rem 2. Kiem tra cong DISPLAY_PORT co bi ung dung khac chiem dung hay khong
powershell -NoProfile -Command "try { $c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', %DISPLAY_PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if not errorlevel 1 (
  echo [LOI] Cong %DISPLAY_PORT% dang duoc mot ung dung khac su dung ^(khong phai tien trinh StudyAI^).
  echo Vui long tat ung dung dang chiem cong %DISPLAY_PORT% hoac doi gia tri PORT trong file .env.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Dang cai dat thu vien Node.js (npm install)...
  call npm install
  if errorlevel 1 (
    echo [LOI] Cai dat dependencies that bai.
    pause
    exit /b 1
  )
)

if /i "%~1"=="--rebuild" (
  echo [2/3] Dang build lai giao dien React (npm run build)...
  call npm run build
  if errorlevel 1 (
    echo [LOI] Build production that bai.
    pause
    exit /b 1
  )
) else if not exist "dist\index.html" (
  echo [2/3] Chua thay thu muc dist\. Dang build production (npm run build)...
  call npm run build
  if errorlevel 1 (
    echo [LOI] Build production that bai.
    pause
    exit /b 1
  )
) else (
  echo [2/3] Da co san thu muc dist\index.html. ^(Chay "start-server.bat --rebuild" neu muon build lai^)
)

if not exist ".env" (
  echo.
  echo [CANH BAO] Chua co file .env trong thu muc du an.
  echo Website van hoat dong binh thuong, nhung chuc nang AI nhap de can GEMINI_API_KEY trong file .env.
  echo Hay chay: copy .env.example .env   sau do mo .env va dien GEMINI_API_KEY.
  echo.
)

set NODE_ENV=production

echo [3/3] Dang khoi dong server StudyAI tai cong %DISPLAY_PORT%...
echo.
echo   - Truy cap tren may nay: http://localhost:%DISPLAY_PORT%
echo   - Dia chi mang LAN ^(neu mo port trong Windows Firewall^):
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /i "IPv4"') do (
  for /f "tokens=* delims= " %%b in ("%%a") do echo     http://%%b:%DISPLAY_PORT%
)
echo.
echo Nhan Ctrl+C trong cua so nay hoac chay stop-server.bat de dung server.
echo ========================================================
echo.

powershell -NoProfile -Command "$p = Start-Process -FilePath 'node' -ArgumentList 'server.ts' -NoNewWindow -PassThru; Set-Content -Path 'server.pid' -Value $p.Id -Encoding ASCII; $p.WaitForExit(); exit $p.ExitCode"
set EXIT_CODE=%errorlevel%

if exist "server.pid" del /q "server.pid"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [LOI] Server da dung voi ma loi %EXIT_CODE%.
  pause
  exit /b %EXIT_CODE%
)

endlocal
