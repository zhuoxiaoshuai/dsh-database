import { MaintenanceError } from '../maintenance-error.mjs'
import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { beginSqlite, closeSqlite, commitSqlite, openSqlite, readSqliteCatalog, rollbackSqlite, sqliteQuote } from './driver.mjs'

const targetOf = plan => `${sqliteQuote(plan.schema)}.${sqliteQuote(plan.table)}`

/** 维护面：本地单文件库，人工结构与记录维护全部开放；AI 通道仍走原有权限分级。 */
export function open(credentials) {
  return openSqlite(credentials)
}

export async function close(connection) {
  closeSqlite(connection)
}

export function verifyIdentity() {}

/**
 * 维护元数据：普通表的列、索引与主键；视图不开放维护。
 * allowMissing 用于建表前（表还不存在）和删表后（表已不存在）的回读。
 */
export function inspect(connection, _schema, table, allowMissing = false) {
  const found = connection.prepare("SELECT type FROM sqlite_master WHERE name = ? AND type IN ('table','view')").get(String(table))
  if (!found) {
    if (!allowMissing) throw new MaintenanceError('维护仅支持已存在的普通表；目标表不存在。')
    return { columns: [], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, primaryKeys: [] }
  }
  if (String(found.type) === 'view') throw new MaintenanceError('SQLite 视图不开放结构或记录维护。')
  const columns = readSqliteCatalog(connection, { kind: 'columns', table: String(table) }).columns
  const indexes = readSqliteCatalog(connection, { kind: 'indexes', table: String(table) }).indexes
  return {
    columns, indexes, constraints: { status: 'actual', values: [] },
    primaryKeys: resolvePrimaryKeys('sqlite', { columns }),
    truncated: columns.length > 500,
  }
}

/** SQLite 没有账号级 DML 授权；能不能写由连接级只读锁和文件权限决定。 */
export function privileges(_connection, _schema, _table, credentials = {}) {
  if (credentials?.readOnly === true) return { insert: false, update: false, delete: false, reason: '该连接已开启只读锁。' }
  return { insert: true, update: true, delete: true }
}

/** 不预检视图/外键依赖：交给 SQLite 自身约束与该步之后的字典回读。 */
export function dependencies() {
  return []
}

/** SQLite 没有会话 SQL 模式；保留空实现满足结构维护契约。 */
export function sqlMode() {
  return ''
}

export async function prepareDml(connection, plan) {
  beginSqlite(connection)
  connection.prepare(`SELECT 1 FROM ${targetOf(plan)} WHERE 1 = 0`).all()
}

export async function executeDml(connection, plan) {
  const result = connection.prepare(String(plan.sql)).run(...(Array.isArray(plan.params) ? plan.params : []))
  return Number(result?.changes ?? 0)
}

export const commit = connection => commitSqlite(connection)
export const rollback = connection => rollbackSqlite(connection)

/**
 * 结构维护不包事务：审批链路没有统一的提交钩子，未提交事务会在会话关闭时整体回滚，
 * 导致「报成功但没生效」。每条 DDL 自动提交，逐步回读字典校验。
 */
export async function prepareDdl() {}

export const readDdl = (connection, _schema, table) => inspect(connection, _schema, table, true)

export async function executeDdl(connection, text) {
  connection.exec(String(text))
}

export async function peekDdl(connection, schema, table) {
  return connection.prepare(`SELECT 1 FROM ${sqliteQuote(schema)}.${sqliteQuote(table)} LIMIT 1`).all()
}

/** 本地文件库的错误是确定的：语句失败即没有生效，不存在「连接中断导致结果未知」。 */
export const isUncertainDdlError = () => false
