/**
 * SQL 错误的结构化分类：先看 errno / sqlState / vendorCode，认不出再退回文案正则。
 *
 * 为什么需要它：`ai-tool-contract.ts` 原来只按中文/英文文案猜类别（`/权限|超时|断开/`），
 * 于是「列名不存在」只能落进笼统的 `validation`，`next` 也就给不出「去读表结构」这种定向建议。
 * 驱动其实已经带回了 errno / SQLSTATE，只是没人读。
 *
 * errno 集合复用 `data-sources/mysql/transient.mjs` 的既有事实源，避免同一份数字维护两遍。
 */
import {
  CONNECTION_CODES,
  CONNECTION_ERRNOS,
  PERMISSION_ERRNOS,
  STATEMENT_TIMEOUT_CODES,
} from './data-sources/mysql/transient.mjs'

export type SqlErrorCause =
  | 'missing-table'
  | 'missing-column'
  | 'syntax'
  | 'permission'
  | 'timeout'
  | 'connection'
  | 'constraint'
  | 'readonly'
  | 'deadlock'
  | 'unknown'

export type SqlErrorVerdict = {
  cause: SqlErrorCause
  /** 与 `ai-tool-contract.ts` 的 category 取值保持一致。 */
  category: 'validation' | 'permission-denied' | 'timeout' | 'disconnected' | 'retryable' | 'execution-failed'
  retryable: boolean
}

const verdict = (
  cause: SqlErrorCause,
  category: SqlErrorVerdict['category'],
  retryable: boolean,
): SqlErrorVerdict => ({ cause, category, retryable })

const MISSING_COLUMN = verdict('missing-column', 'validation', false)
const MISSING_TABLE = verdict('missing-table', 'validation', false)
const SYNTAX = verdict('syntax', 'validation', false)
const PERMISSION = verdict('permission', 'permission-denied', false)
const CONNECTION = verdict('connection', 'disconnected', true)
const TIMEOUT = verdict('timeout', 'timeout', true)
const DEADLOCK = verdict('deadlock', 'retryable', true)
const CONSTRAINT = verdict('constraint', 'validation', false)
const READONLY = verdict('readonly', 'permission-denied', false)

const MYSQL_ERRNO: Record<number, SqlErrorVerdict> = {
  1051: MISSING_TABLE,
  1109: MISSING_TABLE,
  1146: MISSING_TABLE,
  1054: MISSING_COLUMN,
  1064: SYNTAX,
  // 3024 是语句被中断（MariaDB），按可重试的超时处理，不要沿用「字典不可用」语义。
  3024: TIMEOUT,
  1205: DEADLOCK,
  1213: DEADLOCK,
  1048: CONSTRAINT,
  1062: CONSTRAINT,
  1451: CONSTRAINT,
  1452: CONSTRAINT,
  1290: READONLY,
}

const MYSQL_CODE: Record<string, SqlErrorVerdict> = {
  ER_BAD_FIELD_ERROR: MISSING_COLUMN,
  ER_BAD_TABLE_ERROR: MISSING_TABLE,
  ER_NO_SUCH_TABLE: MISSING_TABLE,
  ER_UNKNOWN_TABLE: MISSING_TABLE,
  ER_PARSE_ERROR: SYNTAX,
  ER_SYNTAX_ERROR: SYNTAX,
  ER_ACCESS_DENIED_ERROR: PERMISSION,
  ER_DBACCESS_DENIED_ERROR: PERMISSION,
  ER_TABLEACCESS_DENIED_ERROR: PERMISSION,
  ER_COLUMNACCESS_DENIED_ERROR: PERMISSION,
  ER_SPECIFIC_ACCESS_DENIED_ERROR: PERMISSION,
  ER_OPTION_PREVENTS_STATEMENT: READONLY,
  ER_DUP_ENTRY: CONSTRAINT,
  ER_NO_REFERENCED_ROW_2: CONSTRAINT,
  ER_ROW_IS_REFERENCED_2: CONSTRAINT,
  ER_LOCK_DEADLOCK: DEADLOCK,
  ER_LOCK_WAIT_TIMEOUT: DEADLOCK,
  ER_QUERY_TIMEOUT: TIMEOUT,
  ER_QUERY_INTERRUPTED: TIMEOUT,
}

const ORACLE_CODE: Record<string, SqlErrorVerdict> = {
  'ORA-00942': MISSING_TABLE,
  'ORA-00904': MISSING_COLUMN,
  'ORA-00900': SYNTAX,
  'ORA-00933': SYNTAX,
  'ORA-00936': SYNTAX,
  'ORA-01031': PERMISSION,
  'ORA-00054': DEADLOCK,
  'ORA-04021': DEADLOCK,
  'ORA-00001': CONSTRAINT,
  'ORA-02291': CONSTRAINT,
  'ORA-02292': CONSTRAINT,
  'ORA-12170': CONNECTION,
  'ORA-12514': CONNECTION,
  'ORA-12541': CONNECTION,
  'ORA-03113': CONNECTION,
  'ORA-03114': CONNECTION,
  'ORA-01555': verdict('unknown', 'retryable', true),
}

/** 具体 SQLSTATE 优先于前缀：42S02 是表不存在，不能笼统归成语法错误。 */
const SQLSTATE_EXACT: Record<string, SqlErrorVerdict> = {
  '42S02': MISSING_TABLE,
  '42S22': MISSING_COLUMN,
  '42000': SYNTAX,
  '08003': CONNECTION,
  '08006': CONNECTION,
  '08001': CONNECTION,
}

/** SQLSTATE 前两位的粗分类，作为 errno / code 都缺失时的兜底。 */
const SQLSTATE_PREFIX: Record<string, SqlErrorVerdict> = {
  '08': CONNECTION,
  '28': PERMISSION,
  '40': DEADLOCK,
  '42': SYNTAX,
  'HY': verdict('unknown', 'execution-failed', false),
}

export type SqlErrorInput = {
  errno?: unknown
  code?: unknown
  sqlState?: unknown
  databaseCode?: unknown
}

/**
 * 认得出就返回结构化结论，认不出返回 `undefined`——调用方据此回退到原有的文案正则，
 * 保证未知错误的行为与改造前完全一致。
 */
export function classifySqlError(input: SqlErrorInput): SqlErrorVerdict | undefined {
  const errno = Number(input.errno)
  const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : ''
  const sqlState = typeof input.sqlState === 'string' ? input.sqlState.trim().toUpperCase() : ''
  const databaseCode = typeof input.databaseCode === 'string' ? input.databaseCode.trim().toUpperCase() : ''

  // Oracle 的 vendor code 可能出现在 databaseCode 或 code 上。
  for (const candidate of [databaseCode, code, sqlState]) {
    if (candidate && ORACLE_CODE[candidate]) return ORACLE_CODE[candidate]
  }

  if (Number.isInteger(errno) && errno > 0) {
    if (MYSQL_ERRNO[errno]) return MYSQL_ERRNO[errno]
    if (PERMISSION_ERRNOS.has(errno)) return PERMISSION
    if (CONNECTION_ERRNOS.has(errno)) return CONNECTION
  }

  if (code) {
    if (MYSQL_CODE[code]) return MYSQL_CODE[code]
    if (STATEMENT_TIMEOUT_CODES.has(code)) return TIMEOUT
    if (CONNECTION_CODES.has(code)) return CONNECTION
  }

  if (sqlState.length >= 2) {
    if (SQLSTATE_EXACT[sqlState]) return SQLSTATE_EXACT[sqlState]
    const prefix = SQLSTATE_PREFIX[sqlState.slice(0, 2)]
    if (prefix) return prefix
  }

  return undefined
}

/** 从 SQL 里抽第一个 FROM/INTO/UPDATE 后的表名，用于给「去看表结构」的建议带上具体表。 */
export function guessTableFromSql(sql: unknown): string | undefined {
  if (typeof sql !== 'string') return undefined
  const pattern = /\b(?:from|into|update)\s+([`"\[]?)([A-Za-z_][\w$#]*)\1(?:[`"\]]?)(?:\.([`"\[]?)([A-Za-z_][\w$#]*)\3)?/gi
  // CTE 名是语句里现定义的临时结果集，不是真表：指去 catalog 查它会得到「表不存在」。
  const cteNames = new Set<string>()
  for (const cte of sql.matchAll(/\b(?:with|,)\s*([A-Za-z_][\w$#]*)\s+as\s*\(/gi)) cteNames.add(cte[1].toLowerCase())
  for (const match of sql.matchAll(pattern)) {
    // group 4 是 `schema.table` 里的 table；只有一段时 group 2 就是表名。
    const table = match[4] ?? match[2]
    if (match[4] === undefined && cteNames.has(table.toLowerCase())) continue
    return table
  }
  return undefined
}
