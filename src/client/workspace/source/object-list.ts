/**
 * 「对象」列表页签的唯一 id 与列表状态（方案 A：页签层只有一个对象页签）。
 *
 * 对象页签不按连接拆分：内容跟随当前浏览的连接，列表状态按连接分别保存，
 * 详情仍在各自的 object 页签。这里只做纯函数，工作台与数据源共用同一份口径。
 */
export type ObjectListCategory = 'tables' | 'views' | 'queries' | 'topics' | 'groups'

export type ObjectListState = {
  category: ObjectListCategory
  /** 库名；SQL 列表用。 */
  schema?: string
  /** 消费组名；Kafka 组内 Topic 用。 */
  group?: string
  /** 列表选中项。 */
  name?: string
  /** 列表筛选词。 */
  filter?: string
}

export type ObjectListTab = {
  id: string
  kind?: string
  ownerConnectionId?: string
  state?: { lists?: Record<string, ObjectListState> }
}

/** 全工作台唯一的对象列表页签：不按连接生成，内容由当前浏览连接决定。 */
export const OBJECT_LIST_TAB_ID = 'object-list'
export const OBJECT_LIST_TAB_KIND = 'objects'

/**
 * AI 查询页签 id：按连接唯一。
 *
 * 工作台级页签条与连接内层条共用这一份口径——外层菜单开页签、内层按 owner 过滤，
 * 两处各写一遍 `ai:${id}` 时一旦有一边改格式，页签就会重复或丢失归属。
 */
export const aiTabId = (connectionId: string) => `ai:${connectionId}`

/**
 * 查询页签 id：每次新建一个。所有数据源共用同一规则——
 * SQL 的查询、Kafka 的查询、Redis 的命令台在工作台里是同一种页签，只是内容不同。
 */
export const newQueryTabId = () => `query:${crypto.randomUUID()}`

/** 每个连接各自保留最近一次列表状态（分类/库/选中/筛选）。 */
export function readHomeList(tabs: readonly ObjectListTab[], connectionId: string): ObjectListState | undefined {
  return tabs.find(tab => tab.id === OBJECT_LIST_TAB_ID)?.state?.lists?.[connectionId]
}

/** 只补缺、不改顺序、不激活；已有页签时返回原数组引用。 */
export function ensureHomeTab<T extends ObjectListTab>(tabs: T[]): T[] {
  if (tabs.some(tab => tab.id === OBJECT_LIST_TAB_ID)) return tabs
  return [...tabs, { id: OBJECT_LIST_TAB_ID, kind: OBJECT_LIST_TAB_KIND } as T]
}

/** 写入某连接的列表状态：保留页签位置与身份，不触碰 active。 */
export function patchHomeList<T extends ObjectListTab>(tabs: T[], connectionId: string, list: ObjectListState): T[] {
  const base = ensureHomeTab(tabs)
  return base.map(tab => tab.id === OBJECT_LIST_TAB_ID
    ? { ...tab, state: { ...tab.state, lists: { ...tab.state?.lists, [connectionId]: list } } }
    : tab)
}

/** 左树焦点 → 列表分类与选中项；只决定列表状态，不决定是否激活页签。 */
export function listStateFromFocus(focus: {
  kind: 'schema' | 'folder' | 'table' | 'column' | 'index'
  schema: string
  folder?: 'table' | 'view'
  table?: string
  objectKind?: 'table' | 'view'
}): ObjectListState {
  if (focus.kind === 'schema') return { category: 'tables', schema: focus.schema }
  if (focus.kind === 'folder') return { category: focus.folder === 'view' ? 'views' : 'tables', schema: focus.schema }
  const category = focus.objectKind === 'view' ? 'views' : 'tables'
  return { category, schema: focus.schema, ...(focus.table ? { name: focus.table } : {}) }
}
