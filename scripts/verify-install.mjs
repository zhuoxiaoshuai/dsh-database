// 装包验收三件套：版本 / 产物哈希 / 落盘时间。
// 用法：node scripts/verify-install.mjs [--since <ISO时间|文件路径>] [--dir <安装目录>]
// 三项全过才 exit 0；任一项不满足 exit 1，并逐项打印不满足的 id。
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const WORKSPACE_PKG = join(ROOT, 'package.json')
const WORKSPACE_CLIENT = join(ROOT, 'lib', 'client.js')

/** 解析命令行参数，未知参数直接报错，避免静默跑成默认值 */
function parseArgs(argv) {
  const options = { since: null, dir: null }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    if (key === '--since' && value) {
      options.since = value
      i += 1
    } else if (key === '--dir' && value) {
      options.dir = value
      i += 1
    } else {
      throw new Error(`未知参数: ${key}`)
    }
  }
  return options
}

/** 默认安装目录与 install.cmd 的 :bind_harness 保持一致 */
function defaultInstallDir() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'profiles', 'desktop', 'node_modules', 'dsh-db-suite')
}

async function fileSha256(file) {
  const buffer = await readFile(file)
  return createHash('sha256').update(buffer).digest('hex')
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

function formatTime(ms) {
  const d = new Date(ms)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** --since 支持 ISO 时间或文件路径；未给定时用工作区构建产物 mtime 作为下界 */
async function resolveBuildStart(since) {
  if (!since) {
    const mtime = (await stat(WORKSPACE_CLIENT)).mtimeMs
    return { ms: mtime, label: '工作区 lib/client.js mtime' }
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(since)) {
    const ms = Date.parse(since)
    if (Number.isNaN(ms)) throw new Error(`--since 时间格式无法解析: ${since}`)
    return { ms, label: '--since 参数' }
  }
  const mtime = (await stat(resolve(ROOT, since))).mtimeMs
  return { ms: mtime, label: `--since 文件 ${since}` }
}

/** 单项结果统一格式，避免 PASS/FAIL 与数值脱节 */
function report(step, name, ok, detail) {
  console.log(`[${step}/3] ${name.padEnd(8)}${detail}  ${ok ? 'PASS' : 'FAIL'}`)
  return { name, ok }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const installDir = options.dir ? resolve(options.dir) : defaultInstallDir()
  const installPkg = join(installDir, 'package.json')
  const installClient = join(installDir, 'lib', 'client.js')
  console.log(`安装目录: ${installDir}`)

  const results = []
  // 三件套共用的原始事实，缺文件时统一按失败记账，不中断后续检查
  let workspaceVersion = null
  let installVersion = null
  let workspaceSha = null
  let installSha = null
  let installPkgMtime = null
  let installClientMtime = null
  let buildStart = null

  try {
    workspaceVersion = (await readJson(WORKSPACE_PKG)).version
  } catch (err) {
    console.error(`读取工作区 package.json 失败: ${err.message}`)
  }
  try {
    installVersion = (await readJson(installPkg)).version
    installPkgMtime = (await stat(installPkg)).mtimeMs
  } catch (err) {
    console.error(`读取安装目录 package.json 失败: ${err.message}`)
  }
  try {
    workspaceSha = await fileSha256(WORKSPACE_CLIENT)
  } catch (err) {
    console.error(`读取工作区 lib/client.js 失败: ${err.message}`)
  }
  try {
    installSha = await fileSha256(installClient)
    installClientMtime = (await stat(installClient)).mtimeMs
  } catch (err) {
    console.error(`读取安装目录 lib/client.js 失败: ${err.message}`)
  }
  try {
    buildStart = await resolveBuildStart(options.since)
  } catch (err) {
    console.error(`解析构建开始时间失败: ${err.message}`)
  }

  const versionOk = Boolean(workspaceVersion && installVersion) && workspaceVersion === installVersion
  results.push(report(1, 'version', versionOk, `installed=${installVersion ?? '<missing>'}  workspace=${workspaceVersion ?? '<missing>'}`))

  const shaOk = Boolean(workspaceSha && installSha) && workspaceSha === installSha
  results.push(report(2, 'sha256', shaOk, `installed=${installSha ?? '<missing>'}  workspace=${workspaceSha ?? '<missing>'}`))

  // mtime 必须严格晚于构建开始时间；两者相等视为未重新落盘
  const mtimeOk = Boolean(buildStart) && Boolean(installPkgMtime) && Boolean(installClientMtime) &&
    installPkgMtime > buildStart.ms && installClientMtime > buildStart.ms
  const newer = [installPkgMtime, installClientMtime].filter(Boolean).map(formatTime).join(' / ')
  const startText = buildStart ? `${formatTime(buildStart.ms)} (${buildStart.label})` : '<missing>'
  results.push(report(3, 'mtime', mtimeOk, `installed=${newer || '<missing>'}  buildStart=${startText}`))

  const failed = results.filter(item => !item.ok).map(item => item.name)
  console.log(`RESULT: ${failed.length === 0 ? 'PASS' : 'FAIL'} (${3 - failed.length}/3)${failed.length ? ` 不满足: ${failed.join(', ')}` : ''}`)
  return failed.length === 0 ? 0 : 1
}

try {
  process.exitCode = await main()
} catch (err) {
  console.error(`装包验收失败: ${err.message}`)
  process.exitCode = 1
}
