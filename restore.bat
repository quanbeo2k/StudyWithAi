@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"
title StudyAI - Khoi phuc du lieu (Restore)

echo ========================================================
echo   STUDYAI - KHOI PHUC DU LIEU LOCAL (RESTORE)
echo ========================================================
echo.

if not exist "backups" (
  echo [LOI] Chua co thu muc backups\. Khong co ban sao luu nao de khoi phuc.
  pause
  exit /b 1
)

set /a IDX=0
for /f "delims=" %%D in ('dir /b /ad /o-n "backups\StudyAI_Backup_*" 2^>nul') do (
  set /a IDX+=1
  set "BK_!IDX!=%%D"
  echo   [!IDX!] %%D
)

if !IDX! EQU 0 (
  echo [LOI] Khong tim thay thu muc StudyAI_Backup_* nao trong backups\.
  pause
  exit /b 1
)

echo.
set /p CHOICE="Nhap so thu tu ban backup muon khoi phuc (hoac Nhan Enter de huy): "
if "%CHOICE%"=="" (
  echo Da huy thao tac khoi phuc.
  pause
  exit /b 0
)

set "SELECTED=!BK_%CHOICE%!"
if "%SELECTED%"=="" (
  echo [LOI] Lua chon khong hop le.
  pause
  exit /b 1
)

set "SRC_DIR=backups\%SELECTED%"
if not exist "%SRC_DIR%\data" if not exist "%SRC_DIR%\uploads\exam-images" (
  echo [LOI] Cau truc ban backup "%SRC_DIR%" khong hop le ^(thieu thu muc data va uploads\exam-images^).
  pause
  exit /b 1
)

echo.
echo [CANH BAO QUAN TRONG]
echo Ban da chon khoi phuc tu: %SRC_DIR%
echo Thao tac nay se GHI DE cac tep trong data\ va uploads\exam-images\ hien tai.
echo He thong se tu dong tao mot ban sao luu an toan tam thoi cua du lieu hien tai truoc khi ghi de.
echo.
set /p CONFIRM="Go chinh xac tu DONG Y de tiep tuc (hoac phim bat ky de huy): "
if /i not "%CONFIRM%"=="DONG Y" (
  echo Da huy thao tac restore. Du lieu hien tai duoc giu nguyen.
  pause
  exit /b 0
)

rem 1. Tao ban backup tam thoi cua du lieu hien tai truoc khi ghi de
for /f %%t in ('powershell -NoProfile -Command "Get-Date -Format \"yyyy-MM-dd_HH-mm-ss\""') do set "STAMP=%%t"
set "SAFETY_DIR=backups\PreRestore_Safety_%STAMP%"
mkdir "%SAFETY_DIR%\data" 2>nul
mkdir "%SAFETY_DIR%\uploads\exam-images" 2>nul

echo.
echo [1/2] Dang tao ban sao luu an toan du lieu hien tai tai: %SAFETY_DIR% ...
for %%F in (exam-vault.json exam-results.json exam-sessions.json) do (
  if exist "data\%%F" copy /Y "data\%%F" "%SAFETY_DIR%\data\%%F" >nul
)
if exist "uploads\exam-images" (
  xcopy /E /I /Y /Q "uploads\exam-images\*" "%SAFETY_DIR%\uploads\exam-images\" >nul 2>&1
)

if not exist "data" mkdir "data"
if not exist "uploads\exam-images" mkdir "uploads\exam-images"

rem 2. Thuc hien restore tung phan
echo [2/2] Dang khoi phuc du lieu tu %SRC_DIR% ...
set /a RESTORED=0
set /a FAILED=0

for %%F in (exam-vault.json exam-results.json exam-sessions.json) do (
  if exist "%SRC_DIR%\data\%%F" (
    copy /Y "%SRC_DIR%\data\%%F" "data\%%F" >nul
    if errorlevel 1 (
      echo [LOI] Khong the khoi phuc data\%%F
      set /a FAILED+=1
    ) else (
      echo [OK] Da khoi phuc data\%%F
      set /a RESTORED+=1
    )
  ) else (
    echo [BO QUA] Ban backup khong co data\%%F
  )
)

if exist "%SRC_DIR%\uploads\exam-images" (
  for /f %%c in ('dir /b /a-d "%SRC_DIR%\uploads\exam-images" 2^>nul ^| find /c /v ""') do set /a BK_IMG=%%c
  if !BK_IMG! GTR 0 (
    xcopy /E /I /Y /Q "%SRC_DIR%\uploads\exam-images\*" "uploads\exam-images\" >nul
    if errorlevel 1 (
      echo [LOI] Khong the khoi phuc anh trong uploads\exam-images\
      set /a FAILED+=1
    ) else (
      echo [OK] Da khoi phuc !BK_IMG! tep anh trong uploads\exam-images\
      set /a RESTORED+=!BK_IMG!
    )
  )
)

echo.
if !FAILED! GTR 0 (
  echo [LOI] Qua trinh khoi phuc gap !FAILED! su co.
  echo De phuc hoi lai trang thai truoc do, hay copy thu cong du lieu tu thu muc an toan:
  echo   %SAFETY_DIR%
  pause
  exit /b 1
)

echo [THANH CONG] Da khoi phuc !RESTORED! muc tu "%SRC_DIR%".
echo Ban du phong truoc khi restore van duoc giu lai tai: %SAFETY_DIR%
pause
endlocal
