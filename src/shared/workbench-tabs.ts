import { SQL_FIELD_MAX_LENGTH } from './limits.ts'
import { executionTargetSchema, sanitizeTabBinding, type Connection, type ConnectionWorkbench, type KnowledgeTabBinding } from './workbench.ts'

/**
 * 查询页签的执行目标。页签建立时由左侧当前连接与库写入，之后只由页签自己改：
 * 左侧树切换连接或库、连接工作区重挂，都不再影响已存在页签的目标。
 */
export type TabTarget = { connectionId: string; schema: string }

/** 持久化到工作区布局（workspace-workbench.json）的 SQL 页签；页签不属于任何连接。 */
export type PersistedWorkbenchTab = {
  id: string
  name: string
  sql: string
  target: TabTarget
  /** 创建序号：按同名连接分组取组内最大号 + 1（删掉最大号后再新建仍回到该号），拖拽不改；缺失时由 sanitizeWorkbenchTabs 补号。 */
  sequence: number
  binding?: KnowledgeTabBinding
  /** 绑定条目所属连接：条目按连接隔离，切目标后要能说清「条目属谁」。 */
  bindingConnectionId?: string
}

export type TabTargetResolution =
  | { status: 'ready'; connection: Connection; schema: string }
  | { status: 'offline'; connection: Connection; schema: string }
  | { status: 'missing'; connectionId: string }

/** 跨连接混排后同时打开的查询页签上限。 */
export const WORKBENCH_TAB_MAX = 24
const TAB_ID_MAX = 160
const TAB_NAME_MAX = 80
const SCHEMA_MAX = 128
/** 默认页签名里连接名缩写的最大字数（按 Unicode 码点计）。 */
const TAB_NAME_PREFIX_MAX = 8

/**
 * 新建查询页签的默认名：取连接名首个有效片段作为缩写，再接空格与序号。
 * 例：连接「订单库」→「订单库 1」；连接「MySQL · 10.0.0.1:3306」→「MySQL 1」。
 * 空名回退「SQL」，避免页签头出现只有编号的裸名字。
 */
export function defaultQueryTabName(connectionName: string | undefined, sequence: number): string {
  const index = Number.isInteger(sequence) && sequence > 0 ? sequence : 1
  return `${tabNamePrefix(connectionName)} ${index}`
}

/**
 * 新查询页签的可复用序号：从给定序号起顺延，跳过已存在的同名页签。
 * 工作区重挂时序号会重置，只靠递增仍可能撞上已恢复的「连接名 N」。
 */
export function nextQueryTabName(connectionName: string | undefined, sequence: number, existingNames: Iterable<string>): { name: string; nextSequence: number } {
  const names = new Set(existingNames)
  let index = Number.isInteger(sequence) && sequence > 0 ? sequence : 1
  let name = defaultQueryTabName(connectionName, index)
  while (names.has(name)) name = defaultQueryTabName(connectionName, ++index)
  return { name, nextSequence: index + 1 }
}

/** 连接名缩写：按空白与常见分隔符取首个非空片段，超长按码点截断。 */
function tabNamePrefix(connectionName: string | undefined): string {
  const normalized = String(connectionName ?? '').trim().replace(/\s+/g, ' ')
  const head = normalized.split(/[\s·・|\/\\_:：-]+/u).find(Boolean) ?? ''
  return Array.from(head).slice(0, TAB_NAME_PREFIX_MAX).join('') || 'SQL'
}

/**
 * 把页签目标解析成「用哪个连接、用哪个库」。
 *
 * 目标连接不存在时返回 missing 而不是抛错：页签正文要保留下来供复制或另存。
 * 目标库为空表示跟随该连接的默认目标，与驱动层用同一个解析器，避免两处口径分叉。
 */
export function resolveTabTarget(target: TabTarget | undefined, connections: readonly Connection[]): TabTargetResolution {
  const connectionId = typeof target?.connectionId === 'string' ? target.connectionId.trim() : ''
  const connection = connectionId ? connections.find(item => item.id === connectionId) : undefined
  if (!connection) return { status: 'missing', connectionId }
  const schema = executionTargetSchema(connection, target?.schema)
  return connection.live ? { status: 'ready', connection, schema } : { status: 'offline', connection, schema }
}

/**
 * 页签的执行身份：目标连接、连接代次或库任一变化，上一轮结果就属于陈旧结果。
 * 与 SqlWorkspaceTab 的 viewIdentity 同一形状，切目标即作废旧运行。
 */
export function tabRunIdentity(tabId: string, resolution: Pick<TabTargetResolution, 'status'> & { connection?: Connection; schema?: string }): string {
  return JSON.stringify([resolution.connection?.id || '', resolution.connection?.generation || '', resolution.schema || '', tabId])
}

/** 单个页签的裁剪：任何非法输入都退回「未命名查询 + 空 SQL」，不丢页签身份。 */
function sanitizeTab(value: unknown): PersistedWorkbenchTab | undefined {
  if (!value || typeof value !== 'object') return undefined
  const tab = value as Partial<PersistedWorkbenchTab>
  const id = typeof tab.id === 'string' ? tab.id.trim().slice(0, TAB_ID_MAX) : ''
  if (!id) return undefined
  const connectionId = typeof tab.target?.connectionId === 'string' ? tab.target.connectionId.trim().slice(0, TAB_ID_MAX) : ''
  if (!connectionId) return undefined
  const binding = sanitizeTabBinding(tab.binding)
  const bindingConnectionId = typeof tab.bindingConnectionId === 'string' ? tab.bindingConnectionId.trim().slice(0, TAB_ID_MAX) : ''
  const sequence = typeof tab.sequence === 'number' && Number.isInteger(tab.sequence) && tab.sequence > 0 ? tab.sequence : 0
  return {
    id,
    name: typeof tab.name === 'string' && tab.name.trim() ? tab.name.trim().slice(0, TAB_NAME_MAX) : '未命名查询',
    sql: typeof tab.sql === 'string' ? tab.sql.slice(0, SQL_FIELD_MAX_LENGTH) : '',
    target: {
      connectionId,
      schema: typeof tab.target?.schema === 'string' ? tab.target.schema.trim().slice(0, SCHEMA_MAX) : '',
    },
    sequence,
    ...(binding ? { binding } : {}),
    ...(binding && bindingConnectionId ? { bindingConnectionId } : {}),
  }
}

/** 缺失序号按「已有最大值 + 1」补齐，同一连接内重复序号视同缺失（不同连接允许同号）；返回同一数组。 */
function assignTabSequences(rows: PersistedWorkbenchTab[]): PersistedWorkbenchTab[] {
  const kept = new Set<string>()
  let max = 0
  const keyOf = (row: PersistedWorkbenchTab) => `${row.target.connectionId}\0${row.sequence}`
  // 先认领合法的已有序号（同一连接内重复项只保留第一个），再统一补号。
  for (const row of rows) {
    const key = keyOf(row)
    if (row.sequence > 0 && !kept.has(key)) {
      kept.add(key)
      max = Math.max(max, row.sequence)
    }
  }
  let next = max + 1
  for (const row of rows) {
    if (kept.delete(keyOf(row))) continue
    row.sequence = next++
  }
  return rows
}

/**
 * 新建页签应得的序号：当前正整型序号最大值 + 1，无历史时为 1。
 * 只读给定页签集合的序号，不回收已关闭页签的序号。
 */
export function nextTabSequence(tabs: readonly { sequence?: unknown }[]): number {
  let max = 0
  for (const tab of tabs) {
    const value = tab?.sequence
    if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value > max) max = value
  }
  return max + 1
}

/**
 * 新建查询页签的序号：按同名连接分组（连接名称相同即同组，包括 id 不同的同名连接），
 * 取组内现有最大序号 + 1；无历史时为 1。删掉组内最大号后再新建仍回到该号。
 */
export function nextConnectionTabSequence(
  tabs: readonly { sequence?: unknown; target?: { connectionId?: string }; ownerConnectionId?: string }[],
  target: { connectionId: string; connectionName?: string },
  connectionNameOf: (connectionId: string) => string | undefined,
): number {
  const wanted = String(target.connectionName ?? '').trim()
  const related: { sequence?: unknown }[] = []
  for (const tab of tabs) {
    const connectionId = tab.target?.connectionId || tab.ownerConnectionId || ''
    if (!connectionId) continue
    if (connectionId === target.connectionId) { related.push(tab); continue }
    if (!wanted) continue
    if (String(connectionNameOf(connectionId) ?? '').trim() === wanted) related.push(tab)
  }
  return nextTabSequence(related)
}

/**
 * 按可见页签的新顺序回填：orderedIds 只含可见页签 id，它们在 tabs 中占用的槽位按新顺序重排，
 * 其余（不可见/钉住）页签保持原槽位。长度不一致、未知 id、重复 id 时原样返回（引用不变）。
 */
export function applyVisibleOrder<T extends { id: string }>(tabs: readonly T[], orderedIds: readonly string[]): readonly T[] {
  if (!orderedIds.length || orderedIds.length > tabs.length) return tabs
  const wanted = new Set(orderedIds)
  if (wanted.size !== orderedIds.length) return tabs
  const slots: number[] = []
  for (let index = 0; index < tabs.length; index += 1) {
    if (wanted.has(tabs[index].id)) slots.push(index)
  }
  // 未知 id 会让命中槽位少于 orderedIds，按非法输入处理。
  if (slots.length !== orderedIds.length) return tabs
  const byId = new Map<string, T>()
  for (const tab of tabs) byId.set(tab.id, tab)
  const next = tabs.slice()
  let changed = false
  slots.forEach((slot, index) => {
    const tab = byId.get(orderedIds[index])
    if (!tab || next[slot] === tab) return
    next[slot] = tab
    changed = true
  })
  return changed ? next : tabs
}

/**
 * 查询页签的显示名称：已保存取条目标题（回退内部名），未保存取「连接名 · 库名」。
 * target 为 undefined 表示目标连接已删除，正文仍保留供复制或另存。
 */
export function queryTabDisplayName(
  tab: { name?: string; binding?: { title?: string } },
  target: { connectionName?: string; schema?: string } | undefined,
): string {
  if (!target) return '目标已删除'
  const name = typeof tab.name === 'string' ? tab.name.trim() : ''
  if (tab.binding) return (typeof tab.binding.title === 'string' ? tab.binding.title.trim() : '') || name || '未命名查询'
  const connectionName = typeof target.connectionName === 'string' ? target.connectionName.trim() : ''
  const schema = typeof target.schema === 'string' ? target.schema.trim() : ''
  const located = connectionName ? (schema ? `${connectionName} · ${schema}` : connectionName) : schema
  return located || name || '未命名查询'
}

/** 工作区级页签的唯一裁剪入口：去重、限长、限制数量、补序号。 */
export function sanitizeWorkbenchTabs(value: unknown): PersistedWorkbenchTab[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const rows: PersistedWorkbenchTab[] = []
  for (const item of value.slice(0, WORKBENCH_TAB_MAX)) {
    const tab = sanitizeTab(item)
    if (!tab || seen.has(tab.id)) continue
    seen.add(tab.id)
    rows.push(tab)
  }
  return assignTabSequences(rows)
}

/**
 * v2 → v3 一次性迁移：把各连接 workbench 里的 queryTabs 提成工作区级页签，
 * 目标取「原连接 + 该连接保存时的库」。
 *
 * 迁移后 workbench 不再保留 queryTabs / activeTabId，避免两套页签状态并存。
 */
export function migrateLegacyWorkbenchTabs(
  workbenches: Record<string, ConnectionWorkbench>,
  lastActiveId?: string | null,
): { tabs: PersistedWorkbenchTab[]; workbenches: Record<string, ConnectionWorkbench>; activeTabId?: string } {
  const tabs: PersistedWorkbenchTab[] = []
  const next: Record<string, ConnectionWorkbench> = {}
  let preferred: string | undefined
  for (const [connectionId, workbench] of Object.entries(workbenches)) {
    const { queryTabs, activeTabId, ...rest } = workbench
    for (const tab of queryTabs || []) {
      const migrated = sanitizeTab({ ...tab, target: { connectionId, schema: rest.schema || '' } })
      if (migrated) tabs.push(migrated)
    }
    next[connectionId] = rest
    if (connectionId === lastActiveId && activeTabId) preferred = activeTabId
  }
  const activeTabId = preferred && tabs.some(tab => tab.id === preferred) ? preferred : tabs[0]?.id
  return { tabs: assignTabSequences(tabs), workbenches: next, ...(activeTabId ? { activeTabId } : {}) }
}
