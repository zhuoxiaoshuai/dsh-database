import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { mapDbeaverDataSources } from '../shared/dbeaver.ts'
import type { NavicatImportItem, NavicatScanResult, NavicatSkipped } from '../shared/navicat.ts'

const FILE_BYTES_LIMIT = 2 * 1024 * 1024

function emptyScan(platform: string): NavicatScanResult {
  return { platform, supported: true, items: [], queries: [], groups: [], skipped: [], querySkipped: [], removed: [], message: '' }
}

export function scanDbeaverWorkspace(root: string, platform = process.platform): NavicatScanResult {
  const scan = emptyScan(platform)
  if (!existsSync(root)) return { ...scan, message: '没有找到可导入的 DBeaver 连接。' }
  let projects: string[] = []
  try {
    projects = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  } catch {
    return { ...scan, message: '读取 DBeaver 配置失败。' }
  }
  const items: NavicatImportItem[] = []
  const skipped: NavicatSkipped[] = []
  const seen = new Set<string>()
  for (const project of projects) {
    const file = join(root, project, '.dbeaver', 'data-sources.json')
    if (!existsSync(file)) continue
    let raw = ''
    try {
      if (statSync(file).size > FILE_BYTES_LIMIT) {
        skipped.push({ name: project, reason: 'invalid', message: 'DBeaver 配置文件超过 2 MiB，未读取。' })
        continue
      }
      raw = readFileSync(file, 'utf8')
    } catch {
      skipped.push({ name: project, reason: 'invalid', message: 'DBeaver 配置文件无法读取。' })
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch {
      skipped.push({ name: project, reason: 'invalid', message: 'DBeaver 配置文件无法解析。' })
      continue
    }
    const mapped = mapDbeaverDataSources(parsed)
    skipped.push(...mapped.skipped)
    for (const item of mapped.items) {
      const identity = `key:${[item.dialect, item.host.toLowerCase(), item.port, item.username, item.database].join('\0')}`
      const source = item.sourceKey ? `src:${item.sourceKey}` : ''
      if (seen.has(identity) || (source && seen.has(source))) {
        skipped.push({ name: item.name, reason: 'invalid', message: '与本次扫描到的另一条连接重复。' })
        continue
      }
      seen.add(identity)
      if (source) seen.add(source)
      items.push(item)
    }
  }
  return { ...scan, items, skipped, message: items.length ? `找到 ${items.length} 条连接。` : '没有找到可导入的 DBeaver 连接。' }
}

export async function scanDbeaverConnections(): Promise<NavicatScanResult> {
  if (process.platform !== 'win32') {
    return { ...emptyScan(process.platform), supported: false, message: '仅支持读取 Windows 上安装的 DBeaver 配置。' }
  }
  const appData = process.env.APPDATA || ''
  if (!appData) return { ...emptyScan(process.platform), message: '没有找到可导入的 DBeaver 连接。' }
  return scanDbeaverWorkspace(join(appData, 'DBeaverData', 'workspace6'), process.platform)
}