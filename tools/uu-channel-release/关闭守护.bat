@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*Watch-UUChannel*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host ('已停止守护 PID ' + $_.ProcessId) }; if (-not (Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*Watch-UUChannel*' })) { Write-Host '守护未在运行' }"
echo.
echo 提示：开机自启项在 "启动" 文件夹里的 UU通道守护.vbs，删除它即可取消自启。
pause