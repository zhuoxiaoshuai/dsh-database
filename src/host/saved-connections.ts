import { SAVED_CONNECTION_LIMIT } from './connection-settings.ts'
import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { databaseWorkspaceRoot, localDatabaseRoots, resolveDshHome, sharedDatabaseRoot } from './dsh-home.ts'
import type { PasswordProtector } from '../password-protector.ts'
import { windowsPasswordProtector } from '../password-protector.ts'
import type { Connection, ConnectionFolder, ConnectionWorkbench, SharedQueryLastRun, SourceConnectionSettings } from '../shared/workbench.ts'
import { coerceVisibleSchemas, sanitizeConnectionWorkbench } from '../shared/workbench.ts'
import { requireRedactionRules } from '../shared/redaction.ts'
import { folderIdSet, readConnectionFolders } from '../shared/connection-folders.ts'
import { hostModules } from './data-sources/modules.ts'
import { normalizeEnvironment } from '../shared/connection-permission.ts'
import { readJsonFileSync, writeJsonFile, atomicWriteFileSync } from './json-file.ts'

export type StoredConnectionFolder = ConnectionFolder
/** 一次性合并标记：存在即表示已把本机其他数据根的连接并入当前根。 */
const MERGE_MARKER = '.connections-merged-v1'
/** 连接记录文件的安全读取上限：超过即按损坏处理（本机曾被外部进程填成 16MiB+1 空格）。 */
const WORKSPACE_MAX_BYTES = 16 * 1024 * 1024
/** 连接记录文件的原始形状。 */
type WorkspaceFileShape = { version?: number; connections?: unknown; folders?: unknown; lastActiveId?: unknown }

export type StoredDatabaseConnection = {
  id: string
  settings: SourceConnectionSettings
  /** 所属文件夹 id；缺省表示根级 */
  folderId?: string
  desiredState?: 'online' | 'offline'
  protectedPassword?: string
  protectedCa?: string
  /** 连接树下一级 id。空或缺省表示全部。不进会话文件。 */
  visibleSchemas?: string[]
  /** 仅读取旧文件时暂存，落盘前剥离。 */
  workbench?: ConnectionWorkbench
}

export type WorkspaceFile = {
  connections: StoredDatabaseConnection[]
  folders?: StoredConnectionFolder[]
  lastActiveId?: string
}


function workspaceRoot(directory?: string) {
  return databaseWorkspaceRoot(directory)
}

/** Workspace-wide connection coordinates and optional DPAPI secrets. */
export class SavedDatabaseConnections {
  readonly path: string
  readonly passwordStorage: boolean
  readonly root: string
  private broken = false
  private readonly scoped: boolean
  private readonly protector: PasswordProtector
  /** 已解开的凭据 JSON，仅存在于 Host 进程内存；每个连接只保留当前密码/CA 各一份。 */
  #secrets = new Map<string, { ciphertext: string; value: string }>()
  #priming?: Promise<void>
  constructor(directory?: string, protector: PasswordProtector = windowsPasswordProtector) {
    this.scoped = !!directory
    // 未显式指定目录时固定落到机器级共享根：Desktop 与网页版看到同一套连接。
    this.root = directory ? workspaceRoot(directory) : sharedDatabaseRoot()
    this.path = join(this.root, 'database-workspace.json')
    this.protector = protector
    this.passwordStorage = protector.available
  }

  load(): WorkspaceFile {
    const existed = existsSync(this.path)
    // 验收／隔离运行：DSH_DATABASE_NO_MERGE=1 时不从本机其它数据根导入连接，
    // 保证一次性 profile 看到的是真正空白的连接库。
    if (process.env.DSH_DATABASE_NO_MERGE === '1') {
      return existed ? this.parseExisting() : { connections: [] }
    }
    // 文件被删后重新建库时，允许再次从其他本机数据根导入。
    if (!existed) rmSync(join(this.root, MERGE_MARKER), { force: true })
    const file = existed ? this.parseExisting() : this.migrateLegacy()
    return this.mergeLocalRoots(file, existed)
  }

  private parseExisting(): WorkspaceFile {
    try {
      return this.parseFile(readJsonFileSync(this.path, WORKSPACE_MAX_BYTES) as WorkspaceFileShape)
    } catch (error) {
      // 自愈优先：同目录的 .bak 若能通过同样的校验就直接回填，避免一个坏文件让整个面板不可用。
      const recovered = this.recoverFromBackup()
      if (recovered) return recovered
      this.broken = true
      throw new Error('数据库连接记录无法读取，也没有可用的备份可以恢复；原文件已保留。', { cause: error })
    }
  }

  /**
   * 主文件损坏时的自愈：按修改时间从新到旧挑一份能通过 parseFile 的 `.bak` 回填。
   * 坏文件先改名留证再写回（不删坏文件、不动备份）；写回失败则把坏文件放回原位，
   * 保持「原文件已保留」的语义。没有可用备份时返回 undefined，由调用方维持原来的拒绝写盘行为。
   */
  private recoverFromBackup(): WorkspaceFile | undefined {
    const prefix = `${basename(this.path)}.`
    const candidates: Array<{ name: string; path: string; at: number }> = []
    try {
      for (const name of readdirSync(this.root)) {
        // 只认 `<主文件名>...bak`，自愈产生的 .corrupt-* 与临时文件不会入选。
        if (!name.startsWith(prefix) || !name.includes('.bak')) continue
        const path = join(this.root, name)
        try {
          const stats = statSync(path)
          if (stats.size > WORKSPACE_MAX_BYTES) continue
          candidates.push({ name, path, at: stats.mtimeMs })
        } catch { /* 取不到元信息的一份跳过 */ }
      }
    } catch { return undefined }
    candidates.sort((left, right) => right.at - left.at)
    for (const candidate of candidates) {
      let text: string
      let file: WorkspaceFile
      try {
        text = readFileSync(candidate.path, 'utf8')
        file = this.parseFile(JSON.parse(text) as WorkspaceFileShape)
      } catch { continue }
      const broken = `${this.path}.corrupt-${Date.now()}`
      try {
        renameSync(this.path, broken)
        atomicWriteFileSync(this.path, text)
      } catch {
        try { renameSync(broken, this.path) } catch { /* 坏文件副本已经留下 */ }
        continue
      }
      console.warn(`[database] 连接记录损坏，已从 ${candidate.name} 自动恢复，坏文件保留为 ${basename(broken)}。`)
      return file
    }
    return undefined
  }

  /**
   * 单本地一套：把本机其他 DSH 数据根里的连接一次性并入当前根。
   * 只按 id 去重，语义相近但确有区别的连接不会被合并；原文件与来源文件都保留。
   */
  private mergeLocalRoots(file: WorkspaceFile, honorMarker: boolean): WorkspaceFile {
    if (this.scoped) return file
    const marker = join(this.root, MERGE_MARKER)
    if (honorMarker && existsSync(marker)) return file
    const known = new Set(file.connections.map(row => row.id))
    const merged = [...file.connections]
    for (const root of localDatabaseRoots()) {
      if (root === this.root) continue
      const source = join(root, 'database-workspace.json')
      if (!existsSync(source)) continue
      try {
        for (const row of this.parseFile(JSON.parse(readFileSync(source, 'utf8'))).connections) {
          if (known.has(row.id)) continue
          known.add(row.id)
          merged.push(row)
        }
      } catch { /* 另一个根的文件损坏时不影响当前根 */ }
    }
    if (merged.length === file.connections.length) {
      this.markMerged(marker)
      return file
    }
    try {
      // 合并前留本机备份；写盘失败时保持原文件不变。
      if (existsSync(this.path)) copyFileSync(this.path, `${this.path}.${Date.now()}.bak`)
      this.save({ ...file, connections: merged })
      this.markMerged(marker)
      // 回读一次，拿到 folderId 清理后的真实结果。
      try { return this.parseFile(JSON.parse(readFileSync(this.path, 'utf8'))) } catch { return { ...file, connections: merged } }
    } catch {
      return file
    }
  }

  private markMerged(marker: string): void {
    try {
      writeFileSync(marker, JSON.stringify({ at: Date.now(), roots: localDatabaseRoots() }), { mode: 0o600 })
    } catch { /* 标记失败下次会再跑，id 去重保证不会重复导入 */ }
  }

  save(file: WorkspaceFile): void {
    if (this.broken) throw new Error('数据库连接记录损坏，未覆盖原文件。')
    const folders = readConnectionFolders(file.folders)
    const knownFolders = folderIdSet(folders)
    const rows = file.connections.map(row => {
      // 保存路径兜底：非法脱敏规则直接拒绝，不能被静默丢弃或写入存储。
      requireRedactionRules(row.settings?.redactionRules)
      const stored = sanitizeStoredConnection(row)
      // 指向已不存在文件夹的连接回落到根级，避免产生悬挂归类。
      if (stored.folderId && !knownFolders.has(stored.folderId)) delete stored.folderId
      return stored
    })
    if (rows.length > SAVED_CONNECTION_LIMIT) throw new Error('保存的数据库连接数量已达上限。')
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('数据库连接标识重复。')
    const lastActiveId = file.lastActiveId && rows.some(row => row.id === file.lastActiveId) ? file.lastActiveId : undefined
    writeJsonFile(this.path, {
      version: 4,
      ...(folders.length ? { folders } : {}),
      ...(lastActiveId ? { lastActiveId } : {}),
      connections: rows.map(row => ({
        id: row.id,
        settings: row.settings,
        ...(row.folderId ? { folderId: row.folderId } : {}),
        ...(row.desiredState ? { desiredState: row.desiredState } : {}),
        ...(row.protectedPassword ? { protectedPassword: row.protectedPassword } : {}),
        ...(row.protectedCa ? { protectedCa: row.protectedCa } : {}),
        ...(row.visibleSchemas?.length ? { visibleSchemas: row.visibleSchemas } : {}),
      })),
    })
    this.#evictSecrets(rows)
  }

  /**
   * 未命中缓存时一次性解开全部已保存凭据：本机每次启动 PowerShell 约 1 秒，
   * 多条连接共用一次调用，之后双击连接不再触发任何外部进程。
   */
  async primeSecrets(rows: Iterable<StoredDatabaseConnection>): Promise<void> {
    if (this.#priming) return this.#priming
    const pending: Array<{ key: string; ciphertext: string; value: string }> = []
    for (const row of rows) {
      for (const [kind, ciphertext] of [['password', row.protectedPassword], ['ca', row.protectedCa]] as const) {
        if (!ciphertext) continue
        const key = this.secretKey(row.id, kind)
        const cached = this.#secrets.get(key)
        if (!cached || cached.ciphertext !== ciphertext) pending.push({ key, ciphertext, value: '' })
      }
    }
    if (!pending.length) return
    const batch = this.protector.unprotectBatch
    this.#priming = (async () => {
      try {
        const values = batch
          ? await batch.call(this.protector, pending.map(item => item.ciphertext))
          : await Promise.all(pending.map(item => this.protector.unprotect(item.ciphertext)))
        if (Array.isArray(values)) {
          for (let index = 0; index < pending.length; index += 1) {
            const plain = values[index]
            if (typeof plain === 'string') this.#secrets.set(pending[index].key, { ciphertext: pending[index].ciphertext, value: plain })
          }
        }
      } catch { /* 批量失败时由 resolvePassword / resolveCa 逐条回退并给出原有错误 */ }
      finally { this.#priming = undefined }
    })()
    return this.#priming
  }

  private secretKey(id: string, kind: 'password' | 'ca'): string {
    return `${id}\u0000${kind}`
  }

  #evictSecrets(rows: readonly StoredDatabaseConnection[]): void {
    const current = new Map(rows.map(row => [row.id, row]))
    for (const [key, cached] of this.#secrets) {
      const row = current.get(key.split('\u0000')[0])
      const ciphertext = key.endsWith('\u0000password') ? row?.protectedPassword : row?.protectedCa
      if (!row || ciphertext !== cached.ciphertext) this.#secrets.delete(key)
    }
  }

  private async reveal(row: StoredDatabaseConnection, kind: 'password' | 'ca', ciphertext: string, failure: string): Promise<string> {
    const key = this.secretKey(row.id, kind)
    const cached = this.#secrets.get(key)
    let plain: string
    try { plain = cached?.ciphertext === ciphertext ? cached.value : await this.protector.unprotect(ciphertext) }
    catch { throw new Error(failure) }
    this.#secrets.set(key, { ciphertext, value: plain })
    return plain
  }

  async protectPassword(id: string, password: string): Promise<string> {
    const value = JSON.stringify({ id, password })
    const ciphertext = await this.protector.protect(value)
    this.#secrets.set(this.secretKey(id, 'password'), { ciphertext, value })
    return ciphertext
  }

  async resolvePassword(row: StoredDatabaseConnection): Promise<string> {
    if (!row.protectedPassword) throw new Error('已保存密码不可用，请重新输入密码。')
    try {
      const secret = JSON.parse(await this.reveal(row, 'password', row.protectedPassword, '无法读取已保存密码，请重新输入密码。'))
      if (secret.id !== row.id || typeof secret.password !== 'string' || !secret.password) throw new Error()
      return secret.password
    } catch {
      throw new Error('无法读取已保存密码，请重新输入密码。')
    }
  }
  async protectCa(id: string, caPem: string): Promise<string> {
    const value = JSON.stringify({ id, caPem })
    const ciphertext = await this.protector.protect(value)
    this.#secrets.set(this.secretKey(id, 'ca'), { ciphertext, value })
    return ciphertext
  }
  async resolveCa(row: StoredDatabaseConnection): Promise<string> {
    if (!row.protectedCa) return ''
    try {
      const value = JSON.parse(await this.reveal(row, 'ca', row.protectedCa, '无法读取已保存 CA 证书，请重新输入。'))
      if (value.id !== row.id || typeof value.caPem !== 'string') throw new Error()
      return value.caPem
    } catch { throw new Error('无法读取已保存 CA 证书，请重新输入。') }
  }

  private migrateLegacy(): WorkspaceFile {
    const merged = new Map<string, StoredDatabaseConnection>()
    for (const file of this.legacyFiles()) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'))
        if ((parsed.version === 1 || parsed.version === 2) && Array.isArray(parsed.connections)) {
          for (const row of parsed.connections) {
            const stored = sanitizeStoredConnection(row)
            if (!merged.has(stored.id)) merged.set(stored.id, stored)
          }
        }
      } catch { /* keep unreadable legacy files; do not copy them */ }
    }
    const connections = [...merged.values()]
    if (connections.length) this.save({ connections })
    return { connections }
  }

  private legacyFiles(): string[] {
    const names: string[] = []
        const extra = this.scoped ? [] : [join(resolveDshHome(), 'remote-exec'), join(resolveDshHome(), 'remote-exec', 'database-connections')]
    for (const directory of [this.root, join(this.root, 'database-connections'), ...extra]) {
      if (!existsSync(directory)) continue
      for (const name of readdirSync(directory)) {
        if (!name.endsWith('.json') || name === 'database-workspace.json') continue
        names.push(join(directory, name))
      }
    }
    return names
  }

  private parseFile(value: WorkspaceFileShape): WorkspaceFile {
    if (![1, 2, 3, 4].includes(value.version || 0) || !Array.isArray(value.connections) || value.connections.length > SAVED_CONNECTION_LIMIT) throw new Error()
    const folders = readConnectionFolders(value.folders)
    const knownFolders = folderIdSet(folders)
    const connections: StoredDatabaseConnection[] = []
    const seen = new Set<string>()
    for (const row of value.connections) {
      try {
        const stored = sanitizeStoredConnection(row)
        if (seen.has(stored.id)) continue
        if (stored.folderId && !knownFolders.has(stored.folderId)) delete stored.folderId
        seen.add(stored.id)
        connections.push(stored)
      } catch { /* keep remaining connections when one row is invalid */ }
    }
    const lastActiveId = typeof value.lastActiveId === 'string' && connections.some(row => row.id === value.lastActiveId) ? value.lastActiveId : undefined
    return { connections, ...(folders.length ? { folders } : {}), lastActiveId }
  }
}

/**
 * 公共投影 lastRun 的读取出口：lastRun 只由 publicConnection 按执行记录现算补入投影，
 * 无执行记录时字段不存在。公共投影是 sharedQuery 的唯一读者，其他模块从这里取派生值。
 */
export { projectedLastRun } from './workbench-projection.ts'

export function publicConnection(row: StoredDatabaseConnection, live?: Connection, workbench?: ConnectionWorkbench, lastRun?: SharedQueryLastRun, options?: { includeSharedQuerySql?: boolean }): Connection {
  const merged: ConnectionWorkbench = { ...workbench }
  const includeSharedQuerySql = options?.includeSharedQuerySql !== false
  if (merged.aiDocument && (isSqlDataSourceId(merged.aiDocument.sourceId))) {
    const document = merged.aiDocument
    // lastRun 与 getSharedQuery 同源，由调用方按执行记录现算传入；不传时字段不存在，也不落盘。
    merged.sharedQuery = { sql: includeSharedQuerySql ? document.text : '', schema: document.context.schema || '', revision: document.revision, controller: document.controller, controllerReason: document.controllerReason,
      ...(lastRun ? { lastRun } : {}) }
  }
  if (row.visibleSchemas?.length) merged.visibleSchemas = row.visibleSchemas
  else delete merged.visibleSchemas
  return {
    id: row.id,
    name: live?.name || row.settings.name,
    dialect: live?.dialect || row.settings.dialect,
    environment: normalizeEnvironment(live?.environment || row.settings.environment),
    readOnly: row.settings.readOnly === true,
    database: live?.database || ('database' in row.settings ? row.settings.database : ''),
    version: live?.version || '',
    live: !!live?.live,
    ...(row.folderId ? { folderId: row.folderId } : {}),
    desiredState: row.desiredState,
    lifecycle: live?.lifecycle,
    health: live?.health || (live?.live ? 'ready' : 'offline'),
    generation: live?.generation,
    configRevision: live?.configRevision,
    ...(live?.resources ? {resources:structuredClone(live.resources)} : {}),
    databases: live?.databases,
    ...(live?.databaseKeyCounts ? { databaseKeyCounts: structuredClone(live.databaseKeyCounts) } : {}),
    settings: { ...row.settings, caPem: undefined },
    hasPassword: !!row.protectedPassword,
    hasCa: !!row.protectedCa,
    ...(Object.keys(merged).length ? { workbench: merged } : {}),
  }
}

function sanitizeStoredConnection(value: Connection | StoredDatabaseConnection): StoredDatabaseConnection {
  if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 160 || !value.settings) throw new Error('数据库连接记录无效。')
  const settings: SourceConnectionSettings = hostModules.get(value.settings.dialect).connection.normalizeStoredSettings(value.settings)
  const protectedPassword = 'protectedPassword' in value && typeof value.protectedPassword === 'string' && value.protectedPassword
    ? value.protectedPassword.slice(0, 65536)
    : undefined
  const protectedCa = 'protectedCa' in value && typeof value.protectedCa === 'string' && value.protectedCa
    ? value.protectedCa.slice(0, 131072)
    : undefined
  const fromRow = 'visibleSchemas' in value ? value.visibleSchemas : undefined
  const visibleSchemas = coerceVisibleSchemas(fromRow ?? value.workbench?.visibleSchemas)
  const folderId = typeof value.folderId === 'string' && value.folderId && value.folderId.length <= 160 ? value.folderId : undefined
  const workbench = value.workbench ? sanitizeConnectionWorkbench(value.workbench) : undefined
  const legacy = workbench && (workbench.queryTabs?.length || workbench.history?.length || workbench.templates?.length)
  return {
    id: value.id,
    settings,
    ...(folderId ? { folderId } : {}),
    ...(value.desiredState === 'online' || value.desiredState === 'offline' ? { desiredState: value.desiredState } : {}),
    ...(protectedPassword ? { protectedPassword } : {}),
    ...(protectedCa ? { protectedCa } : {}),
    ...(visibleSchemas.length ? { visibleSchemas } : {}),
    ...(legacy && workbench ? { workbench } : {}),
  }
}
