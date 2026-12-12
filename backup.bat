@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title StudyAI - Sao luu du lieu (Backup)

echo ========================================================
echo   STUDYAI - SAO LUU DU LIEU LOCAL (BACKUP)
echo ========================================================
echo.

if not exist "backups" mkdir "backups"

for /f %%t in ('powershell -NoProfile -Command "Get-Date -Format \"yyyy-MM-dd_HH-mm-ss\""') do set "STAMP=%%t"
if "%STAMP%"=="" (
  echo [LOI] Khong the tao dau thoi gian sao luu.
  pause
  exit /b 1
)

set "BK_DIR=backups\StudyAI_Backup_%STAMP%"
set "BK_DATA=%BK_DIR%\data"
set "BK_UPLOADS=%BK_DIR%\uploads\exam-images"

mkdir "%BK_DATA%"
if errorlevel 1 (
  echo [LOI] Khong the tao thu muc sao luu: %BK_DIR%
  pause
  exit /b 1
)
mkdir "%BK_UPLOADS%"

set /a COPIED_FILES=0
set /a FAILED_FILES=0

echo Thu muc sao luu: %BK_DIR%
echo ^(Luu y: Khong sao luu .env, API keys, service account, node_modules hoac dist^)
echo.

for %%F in (exam-vault.json exam-results.json exam-sessions.json) do (
  if exist "data\%%F" (
    copy /Y "data\%%F" "%BK_DATA%\%%F" >nul
    if errorlevel 1 (
      echo [LOI] Khong the sao chep data\%%F
      set /a FAILED_FILES+=1
    ) else if exist "%BK_DATA%\%%F" (
      echo [OK] Da sao luu data\%%F
      set /a COPIED_FILES+=1
    ) else (
      echo [LOI] Khong xac nhan duoc tep sau sao luu: %BK_DATA%\%%F
      set /a FAILED_FILES+=1
    )
  ) else (
    echo [BO QUA] data\%%F chua ton tai ^(khong tao du lieu gia^).
  )
)

set /a IMG_COUNT=0
if exist "uploads\exam-images" (
  for /f %%c in ('dir /b /a-d "uploads\exam-images" 2^>nul ^| find /c /v ""') do set /a IMG_COUNT=%%c
  if !IMG_COUNT! GTR 0 (
    xcopy /E /I /Y /Q "uploads\exam-images\*" "%BK_UPLOADS%\" >nul
    if errorlevel 1 (
      echo [LOI] Khong the sao chep thu muc uploads\exam-images\
      set /a FAILED_FILES+=1
    ) else (
      for /f %%v in ('dir /b /a-d "%BK_UPLOADS%" 2^>nul ^| find /c /v ""') do set /a VERIFIED_IMG=%%v
      echo [OK] Da sao luu !VERIFIED_IMG!/!IMG_COUNT! tep anh trong uploads\exam-images\
      set /a COPIED_FILES+=!VERIFIED_IMG!
    )
  ) else (
    echo [BO QUA] Thu muc uploads\exam-images\ dang rong.
  )
) else (
  echo [BO QUA] Thu muc uploads\exam-images\ chua ton tai.
)

echo StudyAI Local Backup > "%BK_DIR%\backup-info.txt"
echo CreatedAt=%STAMP% >> "%BK_DIR%\backup-info.txt"
echo VerifiedFiles=!COPIED_FILES! >> "%BK_DIR%\backup-info.txt"

echo.
if !FAILED_FILES! GTR 0 (
  echo [CANH BAO] Sao luu hoan tat nhung co !FAILED_FILES! loi. Vui long kiem tra lai quyen ghi o dia.
  pause
  exit /b 1
) else (
  echo [THANH CONG] Da sao luu !COPIED_FILES! tep vao: %BK_DIR%
  echo Khuyen nghi: Copy thu muc "%BK_DIR%" sang USB hoac o cung ngoai de an toan.
)

pause
endlocal
