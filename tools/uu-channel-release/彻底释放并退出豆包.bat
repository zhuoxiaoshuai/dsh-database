@echo off
setlocal
set "PS1=%~dp0Release-UUChannel.ps1"
if not exist "%PS1%" (
    echo [ERROR] Release-UUChannel.ps1 not found next to this file.
    pause
    exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -StopDoubao
exit /b %errorlevel%
