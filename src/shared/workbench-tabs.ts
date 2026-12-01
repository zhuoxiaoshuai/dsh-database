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
  return {
    id,
    name: typeof tab.name === 'string' && tab.name.trim() ? tab.name.trim().slice(0, TAB_NAME_MAX) : '未命名查询',
    sql: typeof tab.sql === 'string' ? tab.sql.slice(0, SQL_FIELD_MAX_LENGTH) : '',
    target: {
      connectionId,
      schema: typeof tab.target?.schema === 'string' ? tab.target.schema.trim().slice(0, SCHEMA_MAX) : '',
    },
    ...(binding ? { binding } : {}),
    ...(binding && bindingConnectionId ? { bindingConnectionId } : {}),
  }
}

/** 工作区级页签的唯一裁剪入口：去重、限长、限制数量。 */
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
  return rows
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
  return { tabs, workbenches: next, ...(activeTabId ? { activeTabId } : {}) }
}
