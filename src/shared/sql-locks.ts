/** 表级数据锁动作：readonly 只拦写，deny 读写都拦。 */
export type TableLockAction = 'readonly' | 'deny'

/** 表级数据锁规则；schema 缺省表示按表名匹配。 */
export interface TableLock {
  schema?: string
  table: string
  action: TableLockAction
}

/** 单连接数据锁规则数量上限，防止持久化配置被误操作撑大。 */
export const MAX_TABLE_LOCKS = 200

/** 表名与 Schema 名长度上限，与连接输入校验保持一致。 */
const TABLE_NAME_MAX_CHARS = 128

const TABLE_LOCK_ACTIONS: readonly TableLockAction[] = ['readonly', 'deny']

export type TableLocksResult = { ok: true; locks: TableLock[] } | { ok: false; error: string }

function lockError(index: number, message: string): TableLocksResult {
  return { ok: false, error: `第 ${index + 1} 条数据锁规则${message}` }
}

/** 缺省返回 undefined；显式给出但不是字符串或 trim 后为空时返回 null。 */
function optionalSchema(raw: Record<string, unknown>): string | undefined | null {
  const value = raw.schema
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text || null
}

/**
 * 校验并归一化表级数据锁规则。
 * 非法输入返回字段级错误而不是抛异常，便于保存路径统一转成用户可读错误。
 */
export function sanitizeTableLocks(value: unknown): TableLocksResult {
  if (value === undefined || value === null) return { ok: true, locks: [] }
  if (!Array.isArray(value)) return { ok: false, error: '数据锁规则必须是数组。' }
  if (value.length > MAX_TABLE_LOCKS) return { ok: false, error: `数据锁规则最多 ${MAX_TABLE_LOCKS} 条。` }
  const locks: TableLock[] = []
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return lockError(index, '格式无效。')
    const raw = entry as Record<string, unknown>
    const table = typeof raw.table === 'string' ? raw.table.trim() : ''
    if (!table) return lockError(index, '的表名不能为空。')
    if (table.length > TABLE_NAME_MAX_CHARS) {
      return lockError(index, `的表名不能超过 ${TABLE_NAME_MAX_CHARS} 个字符。`)
    }
    const schema = optionalSchema(raw)
    if (schema === null) return lockError(index, '的 Schema 不能为空。')
    if (typeof raw.action !== 'string' || !TABLE_LOCK_ACTIONS.includes(raw.action as TableLockAction)) {
      return lockError(index, '的动作必须是 readonly 或 deny。')
    }
    locks.push({
      ...(schema ? { schema } : {}),
      table,
      action: raw.action as TableLockAction,
    })
  }
  return { ok: true, locks }
}

/** 保存路径专用：未提供返回 undefined（区别于显式空数组），非法规则直接抛字段级错误。 */
export function requireTableLocks(value: unknown): TableLock[] | undefined {
  if (value === undefined) return undefined
  const result = sanitizeTableLocks(value)
  if (!result.ok) throw new Error(result.error)
  return result.locks
}

/** 表名比较统一走 trim + 小写，避免大小写和首尾空格导致规则漏配。 */
function sameName(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase()
}

/** 同一匹配层级内 deny 优先于 readonly。 */
function stronger(current: TableLock | undefined, candidate: TableLock): TableLock {
  if (!current) return candidate
  if (current.action === 'deny') return current
  return candidate.action === 'deny' ? candidate : current
}

/** 为一张表找最强命中规则：schema + table 精确规则优先于仅表名规则。 */
function matchLock(locks: readonly TableLock[], schema: string | undefined, table: string): TableLock | undefined {
  let qualified: TableLock | undefined
  let bare: TableLock | undefined
  for (const lock of locks) {
    if (!sameName(lock.table, table)) continue
    if (lock.schema === undefined) {
      bare = stronger(bare, lock)
      continue
    }
    if (schema !== undefined && sameName(lock.schema, schema)) qualified = stronger(qualified, lock)
  }
  return qualified ?? bare
}

export interface TableLockVerdict {
  denied: boolean
  lock?: TableLock
  table?: string
}

/**
 * 判定语句涉及的表是否被数据锁规则拦截。
 * 注意：调用方传入的 tables 可能不含 schema（authorize 输出的表名），
 * 因此 schema 规则只有在表名写成 schema.table 或额外传入 schema 参数时才可能命中。
 * 同一张表命中多条规则时，schema + table 精确规则优先于仅表名规则，同层 deny 优先于 readonly。
 */
export function tableLockVerdict(
  locks: readonly TableLock[] | undefined,
  tables: readonly string[],
  kind: string,
  schema?: string,
): TableLockVerdict {
  if (!locks || locks.length === 0 || tables.length === 0) return { denied: false }
  for (const table of tables) {
    const raw = table.trim()
    if (!raw) continue
    const dot = raw.indexOf('.')
    const qualifier = dot > 0 ? raw.slice(0, dot) : undefined
    const name = dot > 0 ? raw.slice(dot + 1) : raw
    const lock = matchLock(locks, schema ?? qualifier, name)
    if (!lock) continue
    if (lock.action === 'deny' || kind === 'write') return { denied: true, lock, table }
  }
  return { denied: false }
}
