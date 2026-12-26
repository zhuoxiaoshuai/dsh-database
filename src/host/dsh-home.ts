import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  expandPluginChatHome,
  pluginChatHomeFromModuleUrl,
  resolvePluginChatDshHome,
} from '../chat-kit/host/dsh-home.ts'

/** 从插件模块路径反推宿主 home（兼容 pnpm hoisted 与 generation 布局）。 */
export const homeFromModuleUrl = pluginChatHomeFromModuleUrl

/**
 * 解析宿主 home，供数据库落盘使用。
 * 顺序：DSH_HOME → 插件所在 profile 反推 → Desktop 旧 APPDATA 布局 → ~/.dsh。
 * 反推优先于 APPDATA，保证 Desktop 换 profile（harness / ~/.dsh）时数据跟随宿主，而不是硬绑某个根。
 */
export function resolveDshHome(env: NodeJS.ProcessEnv = process.env, moduleUrl: string = import.meta.url): string {
  return resolvePluginChatDshHome(env, moduleUrl)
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
  return join(configured ? expandPluginChatHome(configured) : join(homedir(), '.dsh'), 'database')
}

/**
 * 本机历史宿主可能写过连接文件的目录，只读用于一次性合并。
 * DSH_HOME 为空时才把 `~/.dsh` 与 Desktop harness 都算进来。
 */
export function localDatabaseRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const configured = env.DSH_HOME?.trim()
  const roots = new Set<string>([sharedDatabaseRoot(env)])
  if (configured) roots.add(join(expandPluginChatHome(configured), 'database'))
  else roots.add(join(homedir(), '.dsh', 'database'))
  const appdata = env.APPDATA?.trim()
  if (appdata) roots.add(join(appdata, 'dsh-desktop', 'harness', 'database'))
  return [...roots]
}