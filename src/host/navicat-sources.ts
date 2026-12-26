import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonFile } from './json-file.ts'

export type NavicatConnectionRecord = {
  connectionId: string
  /** 上次导入后的连接指纹，用于识别插件内是否被手改。 */
  fingerprint: string
  /** 上次导入时 Navicat 侧的连接名，用于判断插件内是否改过名。 */
  name: string
  updatedAt: string
}

export type NavicatQueryRecord = {
  entryId: string
  version: number
  sqlHash: string
  title: string
  schema: string
  updatedAt: string
}

export type NavicatGroupRecord = {
  folderId: string
  path: string
  updatedAt: string
}

export type NavicatSourceFile = {
  version: 1
  connections: Record<string, NavicatConnectionRecord>
  queries: Record<string, NavicatQueryRecord>
  groups: Record<string, NavicatGroupRecord>
}

const KEY_LIMIT = 512
const RECORD_LIMIT = 500

function clip(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function empty(): NavicatSourceFile {
  return { version: 1, connections: {}, queries: {}, groups: {} }
}

/** 导入来源与插件对象的对应关系；旁路存储，删文件即可重置对账。 */
export class NavicatSourceStore {
  readonly path: string
  constructor(root: string, fileName = 'navicat-sources.json') { this.path = join(root, fileName) }

  load(): NavicatSourceFile {
    if (!existsSync(this.path)) return empty()
    try {
      const value = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<NavicatSourceFile>
      if (value.version !== 1) return empty()
      return sanitize(value)
    } catch {
      // 对账文件损坏不影响连接本身；当作首次导入重建。
      return empty()
    }
  }

  save(file: NavicatSourceFile): void {
    writeJsonFile(this.path, sanitize(file))
  }
}

function sanitize(value: Partial<NavicatSourceFile>): NavicatSourceFile {
  const next = empty()
  const connections = value.connections && typeof value.connections === 'object' ? Object.entries(value.connections) : []
  for (const [key, raw] of connections.slice(0, RECORD_LIMIT)) {
    if (!key || key.length > KEY_LIMIT || !raw || typeof raw !== 'object') continue
    const connectionId = clip((raw as NavicatConnectionRecord).connectionId, 160)
    if (!connectionId) continue
    next.connections[key] = {
      connectionId,
      fingerprint: clip((raw as NavicatConnectionRecord).fingerprint, 1024),
      name: clip((raw as NavicatConnectionRecord).name, 80),
      updatedAt: clip((raw as NavicatConnectionRecord).updatedAt, 40),
    }
  }
  const queries = value.queries && typeof value.queries === 'object' ? Object.entries(value.queries) : []
  for (const [key, raw] of queries.slice(0, RECORD_LIMIT)) {
    if (!key || key.length > KEY_LIMIT || !raw || typeof raw !== 'object') continue
    const entryId = clip((raw as NavicatQueryRecord).entryId, 160)
    if (!entryId) continue
    const version = Number((raw as NavicatQueryRecord).version)
    next.queries[key] = {
      entryId,
      version: Number.isInteger(version) && version > 0 ? version : 1,
      sqlHash: clip((raw as NavicatQueryRecord).sqlHash, 128),
      title: clip((raw as NavicatQueryRecord).title, 80),
      schema: clip((raw as NavicatQueryRecord).schema, 128),
      updatedAt: clip((raw as NavicatQueryRecord).updatedAt, 40),
    }
  }
  const groups = value.groups && typeof value.groups === 'object' ? Object.entries(value.groups) : []
  for (const [key, raw] of groups.slice(0, RECORD_LIMIT)) {
    if (!key || key.length > KEY_LIMIT || !raw || typeof raw !== 'object') continue
    const folderId = clip((raw as NavicatGroupRecord).folderId, 160)
    if (!folderId) continue
    next.groups[key] = {
      folderId,
      path: clip((raw as NavicatGroupRecord).path, 200),
      updatedAt: clip((raw as NavicatGroupRecord).updatedAt, 40),
    }
  }
  return next
}
