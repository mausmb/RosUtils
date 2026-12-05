@echo off
chcp 65001 >nul
setlocal

REM ============================================================================
REM Varna nadgradnja ROS Web aplikacije z varnostno kopijo config\
REM ============================================================================

set "SVC_NAME=RosUtilsWeb"
set "APP_DIR=%~dp0..\.."
for %%I in ("%APP_DIR%") do set "APP_DIR=%%~fI"
set "STAMP=%DATE:~-4%%DATE:~3,2%%DATE:~0,2%_%TIME:~0,2%%TIME:~3,2%"
set "STAMP=%STAMP: =0%"
set "BACKUP_DIR=%APP_DIR%\backups\config_%STAMP%"

echo [1/4] Ustvarjanje varnostne kopije config\ v %BACKUP_DIR%...
if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"
xcopy "%APP_DIR%\config\*.json" "%BACKUP_DIR%\" /Y /I >nul

echo [2/4] Ustavljanje Windows storitve %SVC_NAME% (ce tece)...
sc query %SVC_NAME% >nul 2>&1
if %ERRORLEVEL%==0 (
  net stop %SVC_NAME% >nul 2>&1
)

echo [3/4] Sedaj razpakirajte novo razlicico ZIP v %APP_DIR% (config\ se ne prepise).
echo       Pritisnite poljubno tipko, ko je kopiranje koncano...
pause

echo [4/4] Ponovni zagon storitve %SVC_NAME%...
sc query %SVC_NAME% >nul 2>&1
if %ERRORLEVEL%==0 (
  net start %SVC_NAME%
)
echo Nadgradnja zakljucena. Varnostna kopija nastavitev: %BACKUP_DIR%
pause
