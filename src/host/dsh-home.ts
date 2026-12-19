import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 向上查找 `profiles` 目录的最大层数，避免异常路径下无限回溯。 */
const MAX_PROFILE_LOOKUP_DEPTH = 12

/**
 * 从插件模块路径反推宿主 home。
 * 命中 `.../profiles/<name>/...` 时返回 `profiles` 的父目录，否则 undefined。
 * 兼容 pnpm hoisted（`profiles/<name>/node_modules`）与 generation（`profiles/<name>/.generations`）布局。
 */
export function homeFromModuleUrl(moduleUrl: string): string | undefined {
  let current: string
  try {
    current = dirname(fileURLToPath(moduleUrl))
  } catch {
    return undefined
  }
  for (let depth = 0; depth < MAX_PROFILE_LOOKUP_DEPTH; depth += 1) {
    const parent = dirname(current)
    if (parent === current) return undefined
    if (basename(parent) === 'profiles') return dirname(parent)
    current = parent
  }
  return undefined
}

/**
 * 解析宿主 home，供数据库落盘使用。
 * 顺序：DSH_HOME → 插件所在 profile 反推 → Desktop 旧 APPDATA 布局 → ~/.dsh。
 * 反推优先于 APPDATA，保证 Desktop 换 profile（harness / ~/.dsh）时数据跟随宿主，而不是硬绑某个根。
 */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env, moduleUrl: string = import.meta.url): string {
  const configured = env.DSH_HOME?.trim()
  if (configured) return expandHome(configured)
  const fromProfile = homeFromModuleUrl(moduleUrl)
  if (fromProfile) return fromProfile
  const appdata = env.APPDATA?.trim()
  if (appdata) {
    const desktop = join(appdata, 'dsh-desktop', 'harness')
    if (existsSync(desktop)) return desktop
  }
  return join(homedir(), '.dsh')
}

/** 展开 `~` / `~/x` / `~\x`，其余按当前工作目录解析为绝对路径。 */
function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return resolve(value)
}

export function databaseWorkspaceRoot(directory?: string): string {
  return directory || join(resolveDshHome(), 'database')
}

/**
 * 数据库连接记录的固定根：同一 Windows 用户下 Desktop 与网页/CLI 版共用一份。
 * 显式配置 DSH_HOME 时尊重配置；未配置时不再随宿主 profile 漂移到 harness。
 */
export function sharedDatabaseRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DSH_HOME?.trim()
  return join(configured ? expandHome(configured) : join(homedir(), '.dsh'), 'database')
}

/**
 * 本机历史宿主可能写过连接文件的目录，只读用于一次性合并。
 * DSH_HOME 为空时才把 `~/.dsh` 与 Desktop harness 都算进来。
 */
export function localDatabaseRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = env.DSH_HOME?.trim()
  const roots = new Set<string>([sharedDatabaseRoot(env)])
  if (configured) roots.add(join(expandHome(configured), 'database'))
  else roots.add(join(homedir(), '.dsh', 'database'))
  const appdata = env.APPDATA?.trim()
  if (appdata) roots.add(join(appdata, 'dsh-desktop', 'harness', 'database'))
  return [...roots]
}
