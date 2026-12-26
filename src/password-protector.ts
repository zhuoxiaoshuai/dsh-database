import { execFile } from 'node:child_process'
import { join } from 'node:path'

export interface PasswordProtector {
  available: boolean
  protect(value: string): Promise<string>
  unprotect(value: string): Promise<string>
  /** 可选：一次调用解开多个密文，避免为每条连接分别启动外部进程。 */
  unprotectBatch?(values: string[]): Promise<string[]>
}

/** Windows DPAPI: secrets travel over stdin, never command-line arguments. Copied from remote-exec, no package coupling. */
export const windowsPasswordProtector: PasswordProtector = {
  available: process.platform === 'win32',
  protect: async value => (await dpapiBytes('Protect', [Buffer.from(value, 'utf8').toString('base64')]))[0] ?? '',
  unprotect: async value => decode((await dpapiBytes('Unprotect', [value]))[0]),
  unprotectBatch: async values => (await dpapiBytes('Unprotect', values)).map(decode),
}

function decode(encoded: string | undefined): string {
  return Buffer.from(encoded || '', 'base64').toString('utf8')
}

/**
 * 一次 PowerShell 进程处理一批值：本机实测进程冷启动约 1.0–1.4 s，是这条路径的主要成本，
 * 所以多条连接共用一次调用。stdin 每行一个 base64 值，stdout 每行一个 base64 结果，顺序与输入一致。
 */
function dpapiBytes(action: 'Protect' | 'Unprotect', encoded: string[]): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.reject(new Error('当前平台不支持密码加密保存'))
  if (!encoded.length) return Promise.resolve([])
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $lines=@([Console]::In.ReadToEnd() -split '[\\r\\n]+' | Where-Object { $_ -ne '' }); $out=@(); foreach($line in $lines){ $b=[Convert]::FromBase64String($line); $r=[Security.Cryptography.ProtectedData]::${action}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); $out += [Convert]::ToBase64String($r) }; [Console]::Out.Write(($out -join [Environment]::NewLine))`
  return new Promise((resolve, reject) => {
    const child = execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000, maxBuffer: 1048576 }, (error, stdout) => {
      const lines = String(stdout || '').split(/\r?\n/).filter(Boolean)
      if (error || lines.length !== encoded.length) reject(new Error('无法使用当前 Windows 账户保存或读取密码，请重新输入密码'))
      else resolve(lines)
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(encoded.join('\n'))
  })
}
