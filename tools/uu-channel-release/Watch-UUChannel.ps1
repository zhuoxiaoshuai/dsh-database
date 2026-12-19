<#
.SYNOPSIS
    UU 通道守护：后台常驻，发现豆包留下的影子会话就自动注销，全程不需要管理员、不需要点按钮。

.DESCRIPTION
    每 5 秒检查一次：
      · 有没有豆包影子会话（会话 ID>=2，含 pip_main，或名字是 GUID#0 形态且 console 仍活动）
      · UU 的 GameViewerServer 是不是掉到了非 console 会话
    满足任一条件就用 WTSLogoffSession 注销（非管理员即可），让 UU 服务端回到 console 会话。

    安全阀：如果检测到 3389 上存在已建立的连接（真的有人在用远程桌面），本轮跳过，
    不会去踢人。日志写 uu-watch.log，只保留最近 2000 行。

.PARAMETER IntervalSeconds   检查间隔，默认 5 秒。
.PARAMETER Quiet             不打印到控制台（作为后台任务时用）。
.PARAMETER Once              只检查一轮就退出，便于手动测试。
#>
[CmdletBinding()]
param(
    [int]$IntervalSeconds = 5,
    [switch]$Quiet,
    [switch]$Once
)

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$logPath = Join-Path $root 'uu-watch.log'

if (-not ('UuWtsW' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UuWtsW
{
    [StructLayout(LayoutKind.Sequential)]
    public struct WTS_SESSION_INFO { public int SessionId; public IntPtr pWinStationName; public int State; }

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "WTSEnumerateSessionsW")]
    public static extern int WTSEnumerateSessions(IntPtr hServer, int Reserved, int Version, out IntPtr ppSessionInfo, out int pCount);

    [DllImport("wtsapi32.dll", SetLastError = true)]
    public static extern bool WTSLogoffSession(IntPtr hServer, int sessionId, bool bWait);

    [DllImport("wtsapi32.dll")]
    public static extern void WTSFreeMemory(IntPtr pMemory);

    [DllImport("kernel32.dll")]
    public static extern int WTSGetActiveConsoleSessionId();
}
'@
}

function Write-Log {
    param([string]$Text)
    $line = '{0}  {1}' -f (Get-Date -Format 'MM-dd HH:mm:ss'), $Text
    if (-not $Quiet) { Write-Host $line }
    try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue } catch { }
}

function Get-SessionList {
    $buf = [IntPtr]::Zero; $count = 0
    if ([UuWtsW]::WTSEnumerateSessions([IntPtr]::Zero, 0, 1, [ref]$buf, [ref]$count) -eq 0) { return @() }
    $list = @()
    try {
        $size = [Runtime.InteropServices.Marshal]::SizeOf([type][UuWtsW+WTS_SESSION_INFO])
        for ($i = 0; $i -lt $count; $i++) {
            $info = [Runtime.InteropServices.Marshal]::PtrToStructure([IntPtr]::Add($buf, $i * $size), [type][UuWtsW+WTS_SESSION_INFO])
            $name = ''
            if ($info.pWinStationName -ne [IntPtr]::Zero) { $name = [Runtime.InteropServices.Marshal]::PtrToStringUni($info.pWinStationName) }
            $list += [pscustomobject]@{ Id = $info.SessionId; Name = $name; State = $info.State }
        }
    }
    finally { [UuWtsW]::WTSFreeMemory($buf) }
    return $list
}

Write-Log "守护启动，间隔 ${IntervalSeconds}s，日志 $logPath"

while ($true) {
    try {
        $consoleId = [UuWtsW]::WTSGetActiveConsoleSessionId()
        $sessions = Get-SessionList
        $console = $sessions | Where-Object { $_.Id -eq $consoleId }
        $consoleActive = [bool]($console -and $console.State -eq 0)

        $procs = Get-CimInstance Win32_Process -Property ProcessId, Name, SessionId -ErrorAction SilentlyContinue

        # 安全阀：真有人在用远程桌面就不动手
        $rdpBusy = $false
        try {
            $rdpBusy = [bool](Get-NetTCPConnection -RemotePort 3389 -State Established -ErrorAction SilentlyContinue)
        } catch { }
        if ($rdpBusy) {
            if (-not $Quiet) { Write-Host '.  ' -NoNewline -ForegroundColor DarkGray }
            Start-Sleep -Seconds $IntervalSeconds
            continue
        }

        $targets = @()
        foreach ($s in $sessions) {
            if ($s.Id -eq 0 -or $s.Id -eq $consoleId) { continue }
            if ($s.State -notin @(0, 1, 4, 5)) { continue }
            $hasPip = [bool]($procs | Where-Object { $_.SessionId -eq $s.Id -and $_.Name -eq 'pip_main.exe' })
            $isShadowName = ($s.Name -match '^[0-9a-fA-F]{16,}#\d+$')
            if ($hasPip -or ($isShadowName -and $consoleActive)) { $targets += $s.Id }
        }

        $stuckUu = $procs | Where-Object { $_.Name -match '^GameViewer(Server)?\.exe$' -and $_.SessionId -ne $consoleId -and $_.SessionId -ne 0 }

        if ($targets.Count -gt 0) {
            Write-Log ("发现影子会话 {0}，注销" -f ($targets -join ','))
            foreach ($sid in $targets) {
                $ok = $false
                try { $ok = [UuWtsW]::WTSLogoffSession([IntPtr]::Zero, $sid, $false) } catch { }
                Write-Log ("  会话 {0} 注销 => {1}" -f $sid, $ok)
            }
            Start-Sleep -Seconds 6
            $procs = Get-CimInstance Win32_Process -Property ProcessId, Name, SessionId -ErrorAction SilentlyContinue
            $back = $procs | Where-Object { $_.Name -eq 'GameViewerServer.exe' -and $_.SessionId -eq $consoleId }
            Write-Log ("  GameViewerServer 回到 console: {0}" -f ([bool]$back))
        }
        elseif ($stuckUu) {
            Write-Log ("UU 服务端在非 console 会话（无影子会话）: {0}，等下一轮" -f (($stuckUu | ForEach-Object { "$($_.Name)@$($_.SessionId)" }) -join ','))
        }
        else {
            if (-not $Quiet) { Write-Host '.' -NoNewline -ForegroundColor DarkGray }
        }
    }
    catch {
        Write-Log ("出错: {0}" -f $_.Exception.Message)
    }

    if ($Once) { break }
    Start-Sleep -Seconds $IntervalSeconds
}

# 日志裁剪
try {
    if (Test-Path -LiteralPath $logPath) {
        $all = Get-Content -LiteralPath $logPath -Encoding UTF8
        if ($all.Count -gt 2000) { $all[-2000..-1] | Set-Content -LiteralPath $logPath -Encoding UTF8 }
    }
} catch { }