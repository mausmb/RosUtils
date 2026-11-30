@echo off
setlocal
cd /d "%~dp0.."
echo Gradnja prenosnega Zero-Install ZIP paketa v install\RosUtils-Portable.zip ...
call npm run build:portable
echo.
pause
endlocal
