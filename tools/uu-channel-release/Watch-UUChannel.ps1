<#
.SYNOPSIS
    UU 通道守护：后台常驻。豆包桌面控制结束后自动释放影子会话；UU 服务端挂了或掉线也能自动拉回，全程不需要管理员、不需要点按钮。

.DESCRIPTION
    背景（2026-12-21/22 实证）：
      豆包桌面控制（pip_main.exe）会开一个本地回环 RDP 影子会话（会话 ID>=2，GUID#0 命名）。
      UU 服务端 GameViewerServer 会被服务拉进这个影子会话，外部 UU 客户端就连不上了。
      如果在豆包还在控制时反复把影子会话注销，pip_main 会立刻重建新影子会话（重建一次 = 会话变更一次 =
      UU 服务端被连带重启一次），1 分钟内连着重启 5-6 次后 GameViewerService 触发 crash_threshold 限流：
      约 30 分钟内 132/133 控制码只起 GameViewerHealthd、不起 GameViewerServer，UU 彻底连不上。

    所以本守护不再"见到影子会话就注销"，而是：
      1. 影子会话存在期间，用 pip_main 的日志文件（sdk_storage\log\agent_infra\pip_sdk\pip_main_日期.log）
         的最后写入时间 + pip_main 进程 CPU 时间 + 影子会话集合变化 作为"豆包还在动"的信号：
         → 只要距上次活动不足 -QuietSeconds（默认 75s），就耐心等，不动手；
         → 静默超过 75s 才注销（此时豆包多半已经结束控制，只是残留会话）。
         → 注销后 30 秒内若又冒出影子会话，说明豆包还在控制/在重建：不跟它抢，之后的阈值升到 300s，
           再被重建升到 600s，避免连环重启拖垮 UU 服务。
      2. 没有影子会话时的 UU 服务端健康检查（每 5 秒）：
         → 进程缺失超过 15 秒；或进程在 console 但到 UU 服务器的 TCP 连接为 0 超过 15 秒；
           或滞留在非 console 会话超过 2 轮
         → 通过 GameViewerService 的自定义控制码重启服务端：先 132（停）再 133（启），普通用户即可。
    安全阀：3389 上有已建立连接（真有人在用远程桌面）时本轮跳过。
    修复限频：两次修复至少间隔 60 秒；5 分钟内最多 2 次；一次修复后 12 秒内服务端仍未拉起，
    说明服务可能正处在崩溃限流期，进入 10 分钟冷却不再反复发码。

.PARAMETER IntervalSeconds   检查间隔，默认 5 秒。
.PARAMETER QuietSeconds      影子会话静默多久才注销，默认 75 秒。
.PARAMETER Quiet             不打印到控制台（作为后台任务时用）。
.PARAMETER Once              只检查一轮就退出，便于手动测试。
#>
[CmdletBinding()]
param(
    [int]$IntervalSeconds = 5,
    [int]$QuietSeconds = 75,
    [switch]$Quiet,
    [switch]$Once
)

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$logPath = Join-Path $root 'uu-watch.log'
$pipLogDir = Join-Path $env:LOCALAPPDATA 'DoubaoWork\User Data\sdk_storage\log\agent_infra\pip_sdk'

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

if (-not ('UuSvcCtl' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UuSvcCtl
{
    [StructLayout(LayoutKind.Sequential)]
    private struct SERVICE_STATUS { public uint dwServiceType; public uint dwCurrentState; public uint dwControlsAccepted; public uint dwWin32ExitCode; public uint dwServiceSpecificExitCode; public uint dwCheckPoint; public uint dwWaitHint; }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenSCManagerW(string machine, string database, uint access);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenServiceW(IntPtr scm, string name, uint access);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool ControlService(IntPtr svc, uint control, out SERVICE_STATUS status);
    [DllImport("advapi32.dll")]
    private static extern bool CloseServiceHandle(IntPtr h);

    // GameViewerService 自定义控制码：132 = 停止被控服务端；133 = 启动/恢复被控服务端。
    // 服务的 SDDL 允许交互用户打开 SERVICE_USER_DEFINED_CONTROL(0x100)，所以普通用户就能发。
    public static string Send(uint control)
    {
        IntPtr scm = OpenSCManagerW(null, null, 1);
        if (scm == IntPtr.Zero) return "OpenSCManager err=" + Marshal.GetLastWin32Error();
        IntPtr svc = OpenServiceW(scm, "GameViewerService", 0x100);
        if (svc == IntPtr.Zero) { int e = Marshal.GetLastWin32Error(); CloseServiceHandle(scm); return "OpenService err=" + e; }
        SERVICE_STATUS st;
        bool ok = ControlService(svc, control, out st);
        int err = Marshal.GetLastWin32Error();
        CloseServiceHandle(svc);
        CloseServiceHandle(scm);
        return ok ? "ok" : ("failed err=" + err);
    }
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

function Get-GameViewerServer {
    return @(Get-CimInstance Win32_Process -Filter "Name='GameViewerServer.exe'" -ErrorAction SilentlyContinue)
}

function Get-EstablishedCount {
    param([int[]]$ProcessIds)
    $n = 0
    foreach ($id in $ProcessIds) {
        try {
            $conns = Get-NetTCPConnection -OwningProcess $id -State Established -ErrorAction SilentlyContinue |
                Where-Object { $_.RemoteAddress -and $_.RemoteAddress -ne '127.0.0.1' -and $_.RemoteAddress -ne '::1' }
            $n += @($conns).Count
        } catch { }
    }
    return $n
}

# 豆包桌面控制的活动信号：pip_main 日志最后写入时间 + pip_main 进程总 CPU 时间
function Get-PipActivity {
    $stamp = [datetime]::MinValue
    try {
        $f = Join-Path $pipLogDir ('pip_main_{0}.log' -f (Get-Date -Format 'yyyyMMdd'))
        if (Test-Path -LiteralPath $f) { $stamp = (Get-Item -LiteralPath $f).LastWriteTime }
    } catch { }
    $cpu = 0.0
    try {
        foreach ($p in @(Get-Process -Name 'pip_main' -ErrorAction SilentlyContinue)) { $cpu += $p.TotalProcessorTime.TotalSeconds }
    } catch { }
    return [pscustomobject]@{ Stamp = $stamp; Cpu = $cpu }
}

# ---------------- 共享状态 ----------------
$logoffHistory = New-Object System.Collections.Generic.List[datetime]
$repairHistory = New-Object System.Collections.Generic.List[datetime]
$lastRepair    = [datetime]::MinValue
$repairCooldownUntil = [datetime]::MinValue
$missingSince  = $null
$deadSince     = $null
$stuckRounds   = 0

$sawTargets     = $false
$lastActivity   = [datetime]::MinValue
$lastPipCpu     = -1.0
$lastTargetKey  = ''
$logoffAllowedAt = [datetime]::MinValue
$lastLogoffAt   = [datetime]::MinValue
$recreateFlag   = $false
$quietRequired  = $QuietSeconds
$lastSkipNote   = ''

function Invoke-ServerRepair {
    param([string]$Reason, [int]$ConsoleId)
    $now = Get-Date
    if ($now -lt $script:repairCooldownUntil) {
        Write-Log ("  [{0}] 修复冷却中（至 {1:HH:mm:ss}），跳过" -f $Reason, $script:repairCooldownUntil)
        return
    }
    if (($now - $script:lastRepair).TotalSeconds -lt 60) {
        Write-Log ("  [{0}] 距上次修复不足 60 秒，跳过" -f $Reason)
        return
    }
    while ($repairHistory.Count -gt 0 -and ($now - $repairHistory[0]).TotalSeconds -gt 300) { $repairHistory.RemoveAt(0) }
    if ($repairHistory.Count -ge 2) {
        Write-Log ("  [{0}] 5 分钟内已修复 {1} 次，暂缓修复" -f $Reason, $repairHistory.Count)
        return
    }
    Write-Log ("  [{0}] 通过服务控制码重启 UU 服务端（132 停 -> 133 启）" -f $Reason)
    $r1 = [UuSvcCtl]::Send(132)
    Start-Sleep -Milliseconds 1500
    $r2 = [UuSvcCtl]::Send(133)
    $script:lastRepair = Get-Date
    $repairHistory.Add($script:lastRepair)
    $script:missingSince = $null
    $script:deadSince = $null
    $script:stuckRounds = 0
    $up = $false
    for ($i = 0; $i -lt 5; $i++) {
        Start-Sleep -Seconds 2
        $srvNow = Get-GameViewerServer
        if ($srvNow | Where-Object { $_.SessionId -eq $ConsoleId }) { $up = $true; break }
    }
    $srv = Get-GameViewerServer
    Write-Log ("  控制码结果: 132={0} 133={1}；GameViewerServer 在 console: {2} (PID {3})" -f $r1, $r2, $up, (($srv | ForEach-Object { $_.ProcessId }) -join ','))
    if (-not $up) {
        $script:repairCooldownUntil = (Get-Date).AddMinutes(10)
        Write-Log ("  修复后服务端仍未拉起：多为 UU 服务崩溃限流期（连发重启后约 30 分钟内拒拉服务端）；冷却 10 分钟（至 {0:HH:mm:ss}）" -f $script:repairCooldownUntil)
    }
}

Write-Log ("守护启动，间隔 {0}s，影子会话静默阈值 {1}s，日志 {2}" -f $IntervalSeconds, $QuietSeconds, $logPath)

while ($true) {
    try {
        $now = Get-Date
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

        # ---------- 1. 影子会话：等豆包静默后再注销，避免连环重启 ----------
        if ($targets.Count -gt 0) {
            $targetKey = ($targets | Sort-Object) -join ','
            $act = Get-PipActivity

            if (-not $sawTargets) {
                # 新一轮影子会话出现
                $sawTargets = $true
                $lastActivity = $now
                $lastPipCpu = $act.Cpu
                $recreateFlag = $false
                $lastSkipNote = ''
                Write-Log ("发现影子会话 {0}，等豆包静默 {1}s 后再注销（勿在豆包控制中抢会话）" -f $targetKey, $quietRequired)
            }
            else {
                # 活动信号：pip 日志有更新 / pip CPU 增长 / 影子会话集合变了
                $active = $false
                if ($act.Stamp -gt $lastActivity) { $active = $true }
                if ($lastPipCpu -ge 0 -and ($act.Cpu - $lastPipCpu) -gt 0.2) { $active = $true }
                if ($targetKey -ne $lastTargetKey) { $active = $true }
                if ($active) { $lastActivity = $now }
            }
            $lastPipCpu = $act.Cpu
            $lastTargetKey = $targetKey

            # 注销后 30 秒内又见到影子会话 => 豆包重建了，说明它还在控制：拉长下次静默阈值
            if ($lastLogoffAt -ne [datetime]::MinValue -and -not $recreateFlag -and ($now - $lastLogoffAt).TotalSeconds -le 30) {
                $recreateFlag = $true
                $quietRequired = [Math]::Min($quietRequired * 4, 600)
                $lastActivity = $now
                Write-Log ("注销后豆包又重建了影子会话 {0}，判定桌面控制仍在进行；之后需静默 {1}s 再尝试（不跟它抢）" -f $targetKey, $quietRequired)
            }

            $idleSec = ($now - $lastActivity).TotalSeconds
            if ($recreateFlag -or $idleSec -lt $quietRequired) {
                # 豆包还在动：耐心等
            }
            elseif ($now -lt $logoffAllowedAt) {
                # 刚注销过，稍等会话变更完成
            }
            else {
                while ($logoffHistory.Count -gt 0 -and ($now - $logoffHistory[0]).TotalSeconds -gt 300) { $logoffHistory.RemoveAt(0) }
                if ($logoffHistory.Count -ge 3) {
                    Write-Log ("5 分钟内已注销 {0} 轮，暂缓注销影子会话 {1}" -f $logoffHistory.Count, $targetKey)
                }
                else {
                    Write-Log ("豆包已静默 {0:0}s，注销残留影子会话 {1}" -f $idleSec, $targetKey)
                    foreach ($sid in $targets) {
                        $ok = $false
                        try { $ok = [UuWtsW]::WTSLogoffSession([IntPtr]::Zero, $sid, $false) } catch { }
                        Write-Log ("  会话 {0} 注销 => {1}" -f $sid, $ok)
                    }
                    $logoffHistory.Add($now)
                    $lastLogoffAt = $now
                    $logoffAllowedAt = $now.AddSeconds(30)
                    $recreateFlag = $false
                    # 会话注销触发服务会话变更，服务会自己把服务端拉回 console；给 12 秒
                    $back = $false
                    for ($i = 0; $i -lt 6; $i++) {
                        Start-Sleep -Seconds 2
                        $srvAfter = Get-GameViewerServer
                        if ($srvAfter | Where-Object { $_.SessionId -eq $consoleId }) { $back = $true; break }
                    }
                    Write-Log ("  GameViewerServer 回到 console: {0}" -f $back)
                    if ($back) { $quietRequired = $QuietSeconds }
                    else { Invoke-ServerRepair -Reason '注销后服务端未回 console' -ConsoleId $consoleId }
                }
            }
            if ($Once) { break }
            Start-Sleep -Seconds $IntervalSeconds
            continue
        }

        # 影子会话已消失：复位影子相关状态
        if ($sawTargets) {
            Write-Log '影子会话已消失'
            $sawTargets = $false
            $lastActivity = [datetime]::MinValue
            $lastPipCpu = -1.0
            $lastTargetKey = ''
            $quietRequired = $QuietSeconds
            $recreateFlag = $false
        }

        # ---------- 2. 健康检查（此时无影子会话） ----------
        $srvNow = Get-GameViewerServer
        if ($srvNow.Count -eq 0) {
            $deadSince = $null; $stuckRounds = 0
            if (-not $missingSince) {
                $missingSince = Get-Date
                Write-Log 'UU 服务端进程不在'
            }
            elseif (((Get-Date) - $missingSince).TotalSeconds -ge 15) {
                Invoke-ServerRepair -Reason '服务端进程缺失' -ConsoleId $consoleId
            }
        }
        elseif ($srvNow | Where-Object { $_.SessionId -eq $consoleId }) {
            $missingSince = $null; $stuckRounds = 0
            $inCon = @($srvNow | Where-Object { $_.SessionId -eq $consoleId })
            $est = Get-EstablishedCount -ProcessIds @($inCon | ForEach-Object { $_.ProcessId })
            if ($est -gt 0) {
                if ($deadSince) { Write-Log ("UU 服务端连接已恢复（Established {0}）" -f $est) }
                $deadSince = $null
                if (-not $Quiet) { Write-Host '.' -NoNewline -ForegroundColor DarkGray }
            }
            else {
                if (-not $deadSince) {
                    $deadSince = Get-Date
                    Write-Log 'UU 服务端在 console，但到 UU 服务器的连接为 0'
                }
                elseif (((Get-Date) - $deadSince).TotalSeconds -ge 15) {
                    Invoke-ServerRepair -Reason '服务端进程在但连接全部失效' -ConsoleId $consoleId
                }
            }
        }
        else {
            $missingSince = $null; $deadSince = $null
            $stuckRounds++
            Write-Log ("UU 服务端在非 console 会话: {0}（第 {1} 轮）" -f (($srvNow | ForEach-Object { "$($_.ProcessId)@$($_.SessionId)" }) -join ','), $stuckRounds)
            if ($stuckRounds -ge 2) {
                Invoke-ServerRepair -Reason '服务端滞留在非 console 会话' -ConsoleId $consoleId
            }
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