@echo off
chcp 65001 >nul
setlocal

REM ============================================================================
REM Predloga za namestitev ROS Web aplikacije kot Windows Service z NSSM
REM Zahtevan je nssm.exe v PATH ali v isti mapi. Pozenite kot Administrator.
REM ============================================================================

set "SVC_NAME=RosUtilsWeb"
set "APP_DIR=%~dp0..\.."
for %%I in ("%APP_DIR%") do set "APP_DIR=%%~fI"

set "NODE_EXE=%APP_DIR%\runtime\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node.exe"

echo Namestitev Windows storitve %SVC_NAME% (%APP_DIR%)...
nssm install %SVC_NAME% "%NODE_EXE%" "%APP_DIR%\src\server.js"
nssm set %SVC_NAME% AppDirectory "%APP_DIR%"
nssm set %SVC_NAME% AppEnvironmentExtra "NLS_LANG=SLOVENIAN_SLOVENIA.EE8MSWIN1250" "NODE_ENV=production" "IDLE_SHUTDOWN_MIN=0"
nssm set %SVC_NAME% Start SERVICE_AUTO_START
nssm set %SVC_NAME% AppStdout "%APP_DIR%\logs\service-out.log"
nssm set %SVC_NAME% AppStderr "%APP_DIR%\logs\service-err.log"
nssm set %SVC_NAME% AppRotateFiles 1
nssm set %SVC_NAME% AppRotateBytes 10485760
nssm set %SVC_NAME% AppRestartDelay 5000

if not exist "%APP_DIR%\logs" mkdir "%APP_DIR%\logs"
nssm start %SVC_NAME%
echo Storitev %SVC_NAME% je namescena in zagnana. Preverite: http://127.0.0.1:3028/health
pause
