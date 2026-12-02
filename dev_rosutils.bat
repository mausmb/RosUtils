@echo off
setlocal
title RosUtils (DEV :3028)
cd /d "%~dp0"
set "NLS_LANG=SLOVENIAN_SLOVENIA.EE8MSWIN1250"
set "PORT=3028"

echo ========================================================
echo   RosUtils (DEV)
echo   Mapa: %CD%
echo   URL:  http://127.0.0.1:3028
echo ========================================================
echo.

call npm run dev
echo.
echo [INFO] Streznik se je ustavil (exit code: %ERRORLEVEL%).
pause
endlocal
