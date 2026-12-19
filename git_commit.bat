@echo off
setlocal
cd /d "%~dp0"

git config --global credential.helper manager >nul 2>&1
chcp 65001 >nul
title RosUtils - Git Commit in Push

set "REPO_URL=https://github.com/ros-d-o-o/RosUtils.git"
set "BRANCH=main"

if not exist ".git" (
    echo Inicializacija Git repozitorija...
    git init -b %BRANCH%
)

git config core.autocrlf false

git remote get-url origin >nul 2>&1
if errorlevel 1 (
    git remote add origin %REPO_URL%
) else (
    git remote set-url origin %REPO_URL%
)

git symbolic-ref -q HEAD >nul 2>&1
git checkout %BRANCH% >nul 2>&1
if errorlevel 1 (
    git checkout -B %BRANCH% >nul 2>&1
)

echo ========================================================
echo   RosUtils - Git Commit ^& Push na GitHub
echo   Mapa:         %~dp0
echo   Repozitorij:  %REPO_URL%
echo   Aktivna veja: %BRANCH%
echo ========================================================
echo.

git status -s
echo.

if not "%~1"=="" if /i not "%~1"=="--nopause" (
    set "COMMIT_MSG=%~1"
    goto :DO_COMMIT
)

set "COMMIT_MSG="
set /p COMMIT_MSG="Vnesite opis sprememb (Enter za privzeto): "
if "%COMMIT_MSG%"=="" set "COMMIT_MSG=Posodobitev RosUtils (%DATE% %TIME:~0,8%)"

:DO_COMMIT
echo.
echo [1/3] Dodajanje sprememb (git add .)...
git add .

echo.
echo [2/3] Belezenje sprememb (git commit)...
git diff --cached --quiet
if errorlevel 1 (
    git commit -m "%COMMIT_MSG%"
) else (
    echo Ni novih lokalnih sprememb za commit.
)

echo.
echo [3/3] Posiljanje na GitHub (git push -u origin %BRANCH%)...
git push -u origin %BRANCH%

echo.
if %ERRORLEVEL% EQU 0 (
    echo   [USPEH] Spremembe so uspesno poslane na GitHub!
) else (
    echo   [OPOZORILO/NAPAKA] Prislo je do tezave pri posiljanju.
)
echo.
if /i not "%~1"=="--nopause" if /i not "%~2"=="--nopause" pause
endlocal
