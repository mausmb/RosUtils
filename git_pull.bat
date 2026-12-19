@echo off
setlocal
cd /d "%~dp0"

git config --global credential.helper manager >nul 2>&1
chcp 65001 >nul
title RosUtils - Git Pull

set "REPO_URL=https://github.com/ros-d-o-o/RosUtils.git"
set "BRANCH=main"

echo ========================================================
echo   RosUtils - Git Pull
echo   Mapa:         %~dp0
echo   Repozitorij:  %REPO_URL%
echo   Aktivna veja: %BRANCH%
echo ========================================================
echo.

if not exist ".git" (
    git init -b %BRANCH%
    git config core.autocrlf false
    git remote add origin %REPO_URL%
    git fetch origin %BRANCH%
    git checkout -B %BRANCH% origin/%BRANCH%
    goto :FINISH
)

git config core.autocrlf false
git remote get-url origin >nul 2>&1
if errorlevel 1 (
    git remote add origin %REPO_URL%
) else (
    git remote set-url origin %REPO_URL%
)

git pull origin %BRANCH% --no-rebase

:FINISH
echo.
if %ERRORLEVEL% EQU 0 (
    echo   [USPEH] Repozitorij je uspesno posodobljen!
) else (
    echo   [OPOZORILO/NAPAKA] Prislo je do tezave pri prenosu.
)
echo.
if /i not "%~1"=="--nopause" pause
endlocal
