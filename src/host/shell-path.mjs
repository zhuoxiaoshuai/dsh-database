import { join } from 'node:path'

/**
 * Windows PowerShell 5.1 绝对路径。WinForms 对话框（STA）与 Navicat 配置读取共用，
 * 统一放这里，避免各调用方各写一份路径拼接。
 */
export function powershellPath(root = process.env.SystemRoot) {
  return join(root || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}
