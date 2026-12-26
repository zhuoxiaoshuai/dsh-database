<#
.SYNOPSIS
    释放豆包"桌面控制"残留的影子会话，把 UU远程 服务端拉回 console 会话。全程不需要管理员权限。

.DESCRIPTION
    现象：豆包一控制桌面，UU远程 就连不进来，关掉豆包窗口也没用，只能重启。
    原因：豆包 pip_main 会建一个本地回环 RDP 影子会话（会话 ID>=2，名字形如 GUID#0），
          UU 的 GameViewerServer 被跟着拉进这个会话；豆包结束后会话不被销毁，一直 Active。

    清理手段：WTSLogoffSession。该 API 对"自己账号的会话"不需要管理员权限，
              实测非提权状态返回 True 并成功销毁会话；会话销毁后 UU 服务会把
              GameViewerServer 重新拉回 console 会话。所以整个流程不弹 UAC。

.PARAMETER DryRun        只体检，不做修改。
.PARAMETER StopDoubao    先结束豆包进程再清会话。
.PARAMETER NoPause       结束时不等待回车。
.PARAMETER SaveLog       额外把本次输出写入同目录 last-run.log。
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$StopDoubao,
    [switch]$NoPause,
    [switch]$SaveLog
)

$ErrorActionPreference = 'Continue'
$script:Out = New-Object System.Collections.Generic.List[string]

function Say {
    param([string]$Text = '', [string]$Color = 'Gray')
    Write-Host $Text -ForegroundColor $Color
    [void]$script:Out.Add($Text)
}

if (-not ('UuWts' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UuWts
{
    [StructLayout(LayoutKind.Sequential)]
    public struct WTS_SESSION_INFO { public int SessionId; public IntPtr pWinStationName; public int State; }

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "WTSEnumerateSessionsW")]
    public static extern int WTSEnumerateSessions(IntPtr hServer, int Reserved, int Version, out IntPtr ppSessionInfo, out int pCount);

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "WTSQuerySessionInformationW")]
    public static extern int WTSQuerySessionInformation(IntPtr hServer, int sessionId, int wtsInfoClass, out IntPtr ppBuffer, out int pBytesReturned);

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
    // 服务的 SDDL 允许交互用户打开 SERVICE_USER_DEFINED_CONTROL(0x100)，普通用户即可发送。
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

function Get-SessionCountInConsole {
    param([int]$ConsoleId)
    $s = @(Get-CimInstance Win32_Process -Filter "Name='GameViewerServer.exe'" -ErrorAction SilentlyContinue)
    return [pscustomobject]@{
        All       = $s
        InConsole = [bool]($s | Where-Object { $_.SessionId -eq $ConsoleId })
        Any       = ($s.Count -gt 0)
    }
}

function Get-ServerEstablishedCount {
    param($ServerProcs)
    $n = 0
    foreach ($p in $ServerProcs) {
        try {
            $conns = Get-NetTCPConnection -OwningProcess $p.ProcessId -State Established -ErrorAction SilentlyContinue |
                Where-Object { $_.RemoteAddress -and $_.RemoteAddress -ne '127.0.0.1' -and $_.RemoteAddress -ne '::1' }
            $n += @($conns).Count
        } catch { }
    }
    return $n
}

# 非管理员方式重启 UU 服务端：给 GameViewerService 发 132（停）再发 133（启）
function Invoke-SvcRestart {
    param([int]$ConsoleId)
    Say '通过 GameViewerService 控制码重启 UU 服务端（132 停 -> 133 启）...' 'Cyan'
    $r1 = [UuSvcCtl]::Send(132)
    Start-Sleep -Milliseconds 1500
    $r2 = [UuSvcCtl]::Send(133)
    Say ("  控制码结果: 132={0}  133={1}" -f $r1, $r2)
    Start-Sleep -Seconds 4
    $st = Get-SessionCountInConsole -ConsoleId $ConsoleId
    Say ("  GameViewerServer: {0}；在 console: {1}" -f (($st.All | ForEach-Object { "PID $($_.ProcessId)@会话$($_.SessionId)" }) -join ', '), $st.InConsole)
    return $st.InConsole
}

function Get-StateText {
    param([int]$State)
    switch ($State) {
        0 { '活动 Active' } 1 { '已连接 Conn' } 2 { '连接中 ConnQ' } 3 { '影子 Shadow' }
        4 { '已断开 Disc' } 5 { '空闲 Idle' } 6 { '侦听 Listen' } default { "未知($State)" }
    }
}

function Get-Sessions {
    $buf = [IntPtr]::Zero; $count = 0
    if ([UuWts]::WTSEnumerateSessions([IntPtr]::Zero, 0, 1, [ref]$buf, [ref]$count) -eq 0) {
        throw 'WTSEnumerateSessions 失败'
    }
    $list = @()
    try {
        $size = [Runtime.InteropServices.Marshal]::SizeOf([type][UuWts+WTS_SESSION_INFO])
        for ($i = 0; $i -lt $count; $i++) {
            $info = [Runtime.InteropServices.Marshal]::PtrToStructure([IntPtr]::Add($buf, $i * $size), [type][UuWts+WTS_SESSION_INFO])
            $name = ''
            if ($info.pWinStationName -ne [IntPtr]::Zero) { $name = [Runtime.InteropServices.Marshal]::PtrToStringUni($info.pWinStationName) }
            $user = ''; $ub = [IntPtr]::Zero; $ubn = 0
            if ([UuWts]::WTSQuerySessionInformation([IntPtr]::Zero, $info.SessionId, 5, [ref]$ub, [ref]$ubn) -ne 0) {
                if ($ub -ne [IntPtr]::Zero) { $user = [Runtime.InteropServices.Marshal]::PtrToStringUni($ub) }
                [UuWts]::WTSFreeMemory($ub)
            }
            $list += [pscustomobject]@{ Id = $info.SessionId; Name = $name; User = $user; State = $info.State; StateText = (Get-StateText $info.State) }
        }
    }
    finally { [UuWts]::WTSFreeMemory($buf) }
    return $list
}

function Show-Sessions {
    param($Sessions, [int]$ConsoleId, [int[]]$MarkIds = @())
    Say '  会话ID  会话名                        用户                 状态'
    Say '  ------  ----------------------------  -------------------  ----------------'
    foreach ($s in ($Sessions | Sort-Object Id)) {
        $mark = if ($MarkIds -contains $s.Id) { '! ' } elseif ($s.Id -eq $ConsoleId) { '> ' } else { '  ' }
        $n = $s.Name; if ($n.Length -gt 28) { $n = $n.Substring(0, 28) }
        Say ('  {0}{1,-6}  {2,-28}  {3,-19}  {4}' -f $mark, $s.Id, $n, $s.User, $s.StateText)
    }
    Say ''
}

function Get-ShadowSessions {
    param($Sessions, $Procs, [int]$ConsoleId, [bool]$ConsoleActive)
    $ids = @()
    foreach ($s in $Sessions) {
        if ($s.Id -eq 0 -or $s.Id -eq $ConsoleId) { continue }
        if ($s.State -notin @(0, 1, 4, 5)) { continue }
        $hasPip = [bool]($Procs | Where-Object { $_.SessionId -eq $s.Id -and $_.Name -eq 'pip_main.exe' })
        $isShadowName = ($s.Name -match '^[0-9a-fA-F]{16,}#\d+$')
        if ($hasPip -or ($isShadowName -and $ConsoleActive)) { $ids += $s.Id }
    }
    return $ids
}

$admin = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$consoleId = [UuWts]::WTSGetActiveConsoleSessionId()

Say ''
Say '=========== 释放 UU远程 通道（无需管理员）===========' 'Cyan'
Say ("时间 {0} | 管理员 {1} | console 会话 {2}" -f (Get-Date -Format 'MM-dd HH:mm:ss'), $admin, $consoleId)
Say ''

$sessions = Get-Sessions
$consoleState = ($sessions | Where-Object { $_.Id -eq $consoleId })
$consoleActive = [bool]($consoleState -and $consoleState.State -eq 0)

$watchNames = @('pip_main.exe','DoubaoWork.exe','rdpclip.exe','GameViewerServer.exe','GameViewerHealthd.exe','explorer.exe')
$procs = Get-CimInstance Win32_Process -Property ProcessId, Name, SessionId | Where-Object { $_.Name -in $watchNames }

$shadow = Get-ShadowSessions -Sessions $sessions -Procs $procs -ConsoleId $consoleId -ConsoleActive $consoleActive

Show-Sessions -Sessions $sessions -ConsoleId $consoleId -MarkIds $shadow

$uuProcs = Get-CimInstance Win32_Process -Property ProcessId, Name, SessionId | Where-Object { $_.Name -like 'GameViewer*' }
$stuckUu = $uuProcs | Where-Object { $_.Name -match 'GameViewer(Server)?\.exe' -and $_.SessionId -ne $consoleId -and $_.SessionId -ne 0 }

$srvState = Get-SessionCountInConsole -ConsoleId $consoleId
$srvEst = if ($srvState.Any) { Get-ServerEstablishedCount -ServerProcs $srvState.All } else { 0 }
$deadBefore = ($srvState.InConsole -and $srvEst -eq 0)

if ($shadow.Count -gt 0) { Say ("影子会话: {0}" -f ($shadow -join ', ')) 'Yellow' }
else { Say '没有影子会话。' 'Green' }
if ($stuckUu) { Say ("UU 服务端被困在非 console 会话: {0}" -f (($stuckUu | ForEach-Object { "$($_.Name)($($_.ProcessId))@会话$($_.SessionId)" }) -join ', ')) 'Yellow' }
if ($srvState.Any) { Say ("UU 服务端进程: {0}；到 UU 服务器的连接数 {1}" -f (($srvState.All | ForEach-Object { "PID $($_.ProcessId)@会话$($_.SessionId)" }) -join ', '), $srvEst) }
elseif (-not $DryRun) {
    Say 'UU 服务端进程不在。' 'Yellow'
}
Say ''

if ($DryRun) {
    Say '（DryRun：只看不动）' 'Cyan'
    if ($SaveLog) { $script:Out -join "`r`n" | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'last-run.log') -Encoding UTF8 }
    if (-not $NoPause) { Read-Host '按回车关闭' | Out-Null }
    return
}

if ($StopDoubao) {
    Say '结束豆包进程 ...' 'Yellow'
    Get-Process -Name 'pip_main', 'DoubaoWork' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

foreach ($sid in $shadow) {
    Say ("注销会话 {0} ..." -f $sid) 'Cyan'
    $ok = $false
    try { $ok = [UuWts]::WTSLogoffSession([IntPtr]::Zero, $sid, $false) } catch { }
    if ($ok) { Say '  已发送注销。' 'Green' }
    else {
        $err = [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error()).Message
        Say ("  注销失败: {0}" -f $err) 'Red'
    }
}

Start-Sleep -Seconds 3

if ($shadow.Count -gt 0) {
    # UU 服务端若没自动回到 console，再等一轮；还不回就用服务控制码重启
    $st = Get-SessionCountInConsole -ConsoleId $consoleId
    if (-not $st.InConsole) {
        Say 'UU 服务端还没回到 console，再等 4 秒 ...' 'Yellow'
        Start-Sleep -Seconds 4
        $st = Get-SessionCountInConsole -ConsoleId $consoleId
    }
    if (-not $st.InConsole) {
        $fixed = Invoke-SvcRestart -ConsoleId $consoleId
        if (-not $fixed -and $admin) {
            Say '以管理员身份重启 GameViewerService ...' 'Cyan'
            try { Restart-Service GameViewerService -Force -ErrorAction Stop; Start-Sleep -Seconds 4 }
            catch { Say ("  失败: {0}" -f $_.Exception.Message) 'Red' }
        }
        elseif (-not $fixed) {
            Say '控制码重启后 UU 服务端仍未回到 console。' 'Red'
            Say '提示: 若 132/133 只起了 GameViewerHealthd 没起 GameViewerServer，说明 UU 服务在 crash_threshold 限流期（连发重启后约 30 分钟），静默等待自动恢复，或重启电脑。' 'Yellow'
        }
    }
}
elseif ($deadBefore) {
    # 没有影子会话，但服务端进程在、连接数为 0（进程卡死）：直接重启服务端
    Say 'UU 服务端进程在但连接数为 0（已卡死），尝试重启服务端 ...' 'Yellow'
    $fixed = Invoke-SvcRestart -ConsoleId $consoleId
    if (-not $fixed -and $admin) {
        Say '以管理员身份重启 GameViewerService ...' 'Cyan'
        try { Restart-Service GameViewerService -Force -ErrorAction Stop; Start-Sleep -Seconds 4 }
        catch { Say ("  失败: {0}" -f $_.Exception.Message) 'Red' }
    }
    elseif (-not $fixed) {
        Say '控制码重启后 UU 服务端仍未回到 console。' 'Red'
        Say '提示: 若 132/133 只起了 GameViewerHealthd 没起 GameViewerServer，说明 UU 服务在 crash_threshold 限流期（连发重启后约 30 分钟），静默等待自动恢复，或重启电脑。' 'Yellow'
    }
}

Say ''
Say '=========== 结果 ============' 'Cyan'
$final = Get-Sessions
$finalConsoleActive = [bool](($final | Where-Object { $_.Id -eq $consoleId }).State -eq 0)
$procsNow = Get-CimInstance Win32_Process -Property ProcessId, Name, SessionId | Where-Object { $_.Name -in $watchNames }
$left = Get-ShadowSessions -Sessions $final -Procs $procsNow -ConsoleId $consoleId -ConsoleActive $finalConsoleActive
Show-Sessions -Sessions $final -ConsoleId $consoleId -MarkIds $left

$uuNow = Get-CimInstance Win32_Process -Property ProcessId, Name, SessionId | Where-Object { $_.Name -like 'GameViewer*' }
Say ("UU 进程: {0}" -f (($uuNow | ForEach-Object { "$($_.Name)($($_.ProcessId))@会话$($_.SessionId)" }) -join ', '))
$srvFinal = Get-SessionCountInConsole -ConsoleId $consoleId
$estFinal = if ($srvFinal.Any) { Get-ServerEstablishedCount -ServerProcs $srvFinal.All } else { 0 }
Say ("UU 服务端到 UU 服务器的 Established 连接数: {0}" -f $estFinal)
if ($srvFinal.InConsole -and $estFinal -gt 0) {
    Say 'OK：UU 服务端已在 console 会话且连接正常，可以试连。' 'Green'
}
elseif ($srvFinal.InConsole) {
    Say 'UU 服务端已在 console 会话，但连接数为 0（刚重启可能还在连，过几秒再试连）。' 'Yellow'
}
else {
    Say 'UU 服务端仍不在 console 会话。' 'Red'
}
Say ''

if ($SaveLog) {
    try {
        $script:Out -join "`r`n" | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'last-run.log') -Encoding UTF8
        Say ("日志: {0}" -f (Join-Path $PSScriptRoot 'last-run.log')) 'DarkGray'
    } catch { }
}

if (-not $NoPause) { Write-Host ''; Read-Host '按回车关闭' | Out-Null }