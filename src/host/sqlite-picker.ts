import { execFile } from 'node:child_process'
import { closeSync, existsSync, openSync, statSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { assertFileTargetAllowed, DEFAULT_EXTENSIONS, sqliteRoots } from './file-target.mjs'
import { powershellPath } from './shell-path.mjs'

/** 与 file-target.mjs 共用同一份扩展名清单，避免两处各写一份。 */
export const SQLITE_EXTENSIONS: readonly string[] = DEFAULT_EXTENSIONS

export type SqlitePickMode = 'open' | 'new'
export type SqlitePickOutcome = { path: string } | { cancelled: true } | { unsupported: true; message: string }

/**
 * Windows 原生对话框：脚本从 stdin 读 JSON（不拼命令行，避免路径注入），
 * 只回写用户选中的绝对路径；取消时什么都不输出。
 */
export const WINDOWS_PICKER_SCRIPT = String.raw`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$raw=[Console]::In.ReadToEnd()
if(-not $raw){exit 0}
$req=$raw | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
if($req.mode -eq 'new'){
  $d=New-Object System.Windows.Forms.SaveFileDialog
  $d.Title='新建 SQLite 数据库'
  $d.Filter='SQLite 数据库 (*.db)|*.db|SQLite 文件 (*.sqlite;*.sqlite3)|*.sqlite;*.sqlite3'
  $d.DefaultExt='db'
  $d.AddExtension=$true
  $d.FileName=$req.fileName
  $d.OverwritePrompt=$true
}else{
  $d=New-Object System.Windows.Forms.OpenFileDialog
  $d.Title='选择 SQLite 数据库'
  $d.Filter='SQLite 数据库 (*.db;*.sqlite;*.sqlite3)|*.db;*.sqlite;*.sqlite3'
  $d.CheckFileExists=$true
}
if($req.initialDirectory){$d.InitialDirectory=$req.initialDirectory}
if($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK){[Console]::Out.Write($d.FileName)}`

const MAC_OPEN_SCRIPT = 'POSIX path of (choose file with prompt "选择 SQLite 数据库")'
const MAC_SAVE_SCRIPT = (name: string) => `POSIX path of (choose file name with prompt "新建 SQLite 数据库" default name "${name}")`

interface PickerCommand { file: string; args: string[]; stdin?: string }

/** 初始目录优先用当前路径的父目录，其次（配置了白名单时）第一个根；两者都不存在时交给系统默认。 */
export function initialPickDirectory(defaultPath: string | undefined, roots: readonly string[]): string {
  const candidate = defaultPath?.trim() ? dirname(resolve(defaultPath.trim())) : ''
  if (candidate && existsSync(candidate)) return candidate
  return roots.find(root => existsSync(root)) ?? ''
}

function pickerCommand(mode: SqlitePickMode, initialDirectory: string, platform: NodeJS.Platform): PickerCommand | null {
  if (platform === 'win32') {
    // 选择参数经 stdin 传入：脚本内不做字符串拼接，避免引号/空格/中文路径破坏命令。
    const payload = JSON.stringify({ mode, initialDirectory, fileName: 'database.db' })
    return { file: powershellPath(), args: ['-STA', '-NoProfile', '-Command', WINDOWS_PICKER_SCRIPT], stdin: payload }
  }
  if (platform === 'darwin') {
    if (mode === 'new') return { file: 'osascript', args: ['-e', MAC_SAVE_SCRIPT('database.db')] }
    return initialDirectory
      ? { file: 'osascript', args: ['-e', `POSIX path of (choose file with prompt "选择 SQLite 数据库" default location POSIX file "${initialDirectory}")`] }
      : { file: 'osascript', args: ['-e', MAC_OPEN_SCRIPT] }
  }
  if (platform === 'linux') {
    const filter = '--file-filter=SQLite | *.db *.sqlite *.sqlite3'
    if (mode === 'new') return { file: 'zenity', args: ['--file-selection', '--save', '--confirm-overwrite', '--title=新建 SQLite 数据库', '--filename=database.db', filter] }
    return { file: 'zenity', args: ['--file-selection', '--title=选择 SQLite 数据库', filter, ...(initialDirectory ? [`--filename=${initialDirectory}/`] : [])] }
  }
  return null
}

function runPicker(command: PickerCommand, timeoutMs: number): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = execFile(command.file, command.args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) {
        const code = (error as NodeJS.ErrnoException).code
        // 超时：pid 已被 kill，不能当成用户取消以外的成功。
        if (code === 'ETIMEDOUT' || (error as { killed?: boolean }).killed) reject(Object.assign(new Error('选择文件超时，请重试。'), { code: 'pick-timeout' }))
        else if (code === 'ENOENT') reject(Object.assign(new Error('当前环境没有可用的系统文件对话框。'), { code: 'pick-unsupported' }))
        else reject(error)
        return
      }
      resolvePromise(String(stdout || '').replace(/^\uFEFF/, '').trim())
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(command.stdin ?? '')
  })
}

/**
 * 打开系统文件框（open）或另存为框（new）。文件由用户选定即授权；
 * 配置了 `DSH_SQLITE_ROOTS` 时才额外收紧到白名单目录。
 * 新建时不覆盖非空文件；0 字节文件视为刚创建的空库。
 */
export async function pickSqliteFile(options: {
  mode: SqlitePickMode
  defaultPath?: string
  roots?: readonly string[]
  platform?: NodeJS.Platform
  timeoutMs?: number
  /** 测试注入：返回用户选中的路径，空串代表取消。 */
  run?: (command: PickerCommand, timeoutMs: number) => Promise<string>
}): Promise<SqlitePickOutcome> {
  const roots = options.roots ?? sqliteRoots()
  const platform = options.platform ?? process.platform
  const command = pickerCommand(options.mode, initialPickDirectory(options.defaultPath, roots), platform)
  if (!command) return { unsupported: true, message: '当前系统不支持系统文件对话框，请直接粘贴文件路径。' }
  let picked: string
  try {
    picked = await (options.run ?? runPicker)(command, options.timeoutMs ?? 180_000)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: string }).code : undefined
    if (code === 'pick-unsupported') return { unsupported: true, message: '当前环境没有可用的系统文件对话框，请直接粘贴文件路径。' }
    throw error
  }
  if (!picked) return { cancelled: true }
  const extension = extname(picked).toLowerCase()
  if (!SQLITE_EXTENSIONS.includes(extension)) throw new Error('只支持 .db / .sqlite / .sqlite3 文件。')
  // 扩展名在上面单独校验；这里只做可选的目录收紧（未配置白名单时不限制位置）。默认扩展名就是这三种，不重复传。
  assertFileTargetAllowed(picked, { roots: [...roots] })
  if (options.mode === 'new') {
    if (existsSync(picked)) {
      if (statSync(picked).size > 0) throw new Error('该文件已存在，请换一个文件名。')
    } else {
      // wx：只在不存在时创建，避免和外部建文件竞态时截断别人的库。
      closeSync(openSync(picked, 'wx'))
    }
  }
  return { path: picked }
}
