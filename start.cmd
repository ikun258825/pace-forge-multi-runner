@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not exist "config.json" goto setup
if not exist "PaceForgeRunner.exe" goto build
:run
start "" "%CD%\PaceForgeRunner.exe" --auto
if errorlevel 1 goto failed
popd
exit /b 0

:setup
copy /-y "config.example.json" "config.json" <nul >nul
if errorlevel 1 goto failed
type "docs\setup.txt"
echo.
pause
popd
exit /b 0

:build
echo Building Pace Forge Multi Runner...
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File "%CD%\launcher\build.ps1"
if errorlevel 1 goto failed
if not exist "PaceForgeRunner.exe" goto failed
goto run

:failed
echo Startup failed. Check the error above and see README.md.
pause
popd
exit /b 1
