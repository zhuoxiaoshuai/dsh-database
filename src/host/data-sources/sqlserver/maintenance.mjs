import { MaintenanceError, maintenancePrivileges } from '../maintenance-error.mjs'
import { read } from './catalog.mjs'
import { sqlserverDialect } from './driver.mjs'
import { sqlserverQuote } from './sql-shared.mjs'

const quote = value => sqlserverQuote(value)

function requestOf(connection, params = []) {
  const request = connection.request()
  params.forEach((value, index) => request.input(`p${index + 1}`, value))
  return request
}

async function query(connection, text, params = []) {
  const result = await requestOf(connection, params).query(text)
  return result.recordset || []
}

const tri = value => value === null || value === undefined ? 'unknown' : Number(value) === 1 ? true : false

export async function inspect(connection, schema, table, allowMissing = false) {
  const rows = await query(connection,
    `SELECT o.type AS type FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE s.name = @p1 AND o.name = @p2 AND o.is_ms_shipped = 0`, [schema, table])
  const target = rows[0]
  if (!target) {
    if (!allowMissing) throw new MaintenanceError('维护仅支持已确认的普通表或可更新视图。')
    return { columns: [], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, primaryKeys: [] }
  }
  const type = String(target.type || '').toUpperCase()
  if (!['U', 'V'].includes(type)) throw new MaintenanceError('维护仅支持已确认的普通表或可更新视图。')
  if (type === 'V') {
    const view = await query(connection,
      "SELECT IS_UPDATABLE FROM INFORMATION_SCHEMA.VIEWS WHERE TABLE_SCHEMA = @p1 AND TABLE_NAME = @p2", [schema, table])
    const updatable = String(view[0]?.IS_UPDATABLE || '').toUpperCase()
    if (updatable && updatable !== 'YES') throw new MaintenanceError('该视图不可更新，数据库不允许通过该视图写入。')
  }
  const metadata = await read(connection, { kind: 'table', schema, table })
  if (type === 'V') metadata.isView = true
  return metadata
}

export async function privileges(connection, schema, table) {
  try {
    const rows = await query(connection,
      `SELECT HAS_PERMS_BY_NAME(QUOTENAME(@p1) + '.' + QUOTENAME(@p2), 'OBJECT', 'INSERT') AS canInsert,
  HAS_PERMS_BY_NAME(QUOTENAME(@p1) + '.' + QUOTENAME(@p2), 'OBJECT', 'UPDATE') AS canUpdate,
  HAS_PERMS_BY_NAME(QUOTENAME(@p1) + '.' + QUOTENAME(@p2), 'OBJECT', 'DELETE') AS canDelete`, [schema, table])
    const row = rows[0] || {}
    return {
      insert: tri(row.canInsert),
      update: tri(row.canUpdate),
      delete: tri(row.canDelete),
      ...(Object.values({ insert: tri(row.canInsert), update: tri(row.canUpdate), delete: tri(row.canDelete) }).includes('unknown')
        ? { reason: '无法完整读取对象权限，部分维护权限暂无法确认。' } : {}),
    }
  } catch {
    return maintenancePrivileges(new Set(), true)
  }
}

export async function verifyIdentity() {}

export function open(credentials) {
  return sqlserverDialect.openMaintenance(credentials)
}

export function close(connection) {
  return sqlserverDialect.destroy(connection)
}

export async function prepareDml(connection, plan) {
  const sql = (await import('mssql')).default
  await connection.request().batch('SET XACT_ABORT ON')
  const transaction = new sql.Transaction(connection)
  await transaction.begin()
  connection.__dshTransaction = transaction
  const target = `${quote(plan.schema)}.${quote(plan.table)}`
  await new sql.Request(transaction).batch(`SET LOCK_TIMEOUT 5000; SELECT TOP 1 1 FROM ${target}`)
}

export async function executeDml(connection, plan) {
  const sql = (await import('mssql')).default
  const transaction = connection.__dshTransaction
  if (!transaction) throw new MaintenanceError('维护事务尚未开始，请重新预览。')
  const request = new sql.Request(transaction)
  plan.params.forEach((value, index) => request.input(`p${index + 1}`, value))
  const result = await request.query(plan.sql)
  return (result.rowsAffected || []).reduce((sum, value) => sum + Number(value || 0), 0)
}

export async function commit(connection) {
  await connection.__dshTransaction?.commit()
  connection.__dshTransaction = undefined
}

export async function rollback(connection) {
  try {
    await connection.__dshTransaction?.rollback()
  } finally {
    connection.__dshTransaction = undefined
  }
}

export async function prepareDdl(connection) {
  if (connection.__dshTransaction) throw new MaintenanceError('仍有未结束的维护事务，请先提交或回滚。')
  await connection.request().batch('SET XACT_ABORT ON; SET LOCK_TIMEOUT 5000')
}

export function readDdl(connection, schema, table) {
  return inspect(connection, schema, table, true)
}

export async function executeDdl(connection, text) {
  return connection.request().batch(text)
}

export async function peekDdl(connection, schema, table) {
  const rows = await query(connection, `SELECT TOP 1 1 AS ok FROM ${quote(schema)}.${quote(table)}`)
  return rows[0]
}

export async function dependencies(connection, schema, table, creating = false) {
  if (creating) return []
  const rows = await query(connection,
    `SELECT TOP 1 'x' AS hit FROM sys.sql_expression_dependencies d WHERE d.referenced_id = OBJECT_ID(@p1 + '.' + @p2)
UNION ALL
SELECT TOP 1 'x' FROM sys.foreign_keys f WHERE f.referenced_object_id = OBJECT_ID(@p1 + '.' + @p2)`, [schema, table])
  if (rows.length) throw new MaintenanceError('存在视图、例程或外键依赖，结构维护暂不开放。')
  return []
}

export function sqlMode() {
  return ''
}

export const isUncertainDdlError = error => /ECONN|ETIMEOUT|ESOCKET|ConnectionError|connection is closed|socket hang up|TIMEOUT/i
  .test(String(`${error?.code || ''} ${error?.message || ''}`))
