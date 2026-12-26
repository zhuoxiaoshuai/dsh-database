import { MaintenanceError, maintenancePrivileges } from '../maintenance-error.mjs'
import { read } from './catalog.mjs'
import { postgresqlDialect, sql } from './driver.mjs'

const qualified = (schema, table) => `${sql.quote(schema)}.${sql.quote(table)}`

const RELKIND_SQL = `SELECT c.relkind AS kind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`

/**
 * 维护只对普通表与分区表开放：视图与外部表的写入规则无法在本地完整证明，
 * 明确拒绝比让数据库在提交阶段报错更安全。
 */
export async function inspect(connection, schema, table, allowMissing = false) {
  const target = await connection.query({ text: RELKIND_SQL, values: [schema, table] })
  const kind = String(target.rows?.[0]?.kind || '')
  if (!kind) {
    if (!allowMissing) throw new MaintenanceError('维护仅支持已确认存在的普通表。')
    return { columns: [], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, primaryKeys: [] }
  }
  if (kind !== 'r' && kind !== 'p') throw new MaintenanceError('该对象不是普通表，暂不开放维护。')
  return read(connection, { kind: 'table', schema, table })
}

/** 只降级「函数不可用 / 无权限」两类；连接中断等真实故障照常上抛。 */
export async function privileges(connection, schema, table) {
  try {
    const result = await connection.query({
      text: "SELECT has_table_privilege(current_user, $1, 'INSERT') AS ins, has_table_privilege(current_user, $1, 'UPDATE') AS upd, has_table_privilege(current_user, $1, 'DELETE') AS del",
      values: [qualified(schema, table)],
    })
    const row = result.rows?.[0] || {}
    const allowed = new Set()
    if (row.ins === true) allowed.add('INSERT')
    if (row.upd === true) allowed.add('UPDATE')
    if (row.del === true) allowed.add('DELETE')
    return maintenancePrivileges(allowed, false)
  } catch (error) {
    const code = String(error?.code || '')
    if (code !== '42501' && code !== '42883') throw error
    return maintenancePrivileges(new Set(), true)
  }
}

export async function dependencies(db, schema, table, creating = false) {
  if (creating) return []
  const views = await db.query({
    text: `SELECT 1 FROM pg_catalog.pg_depend d JOIN pg_catalog.pg_rewrite r ON r.oid = d.objid JOIN pg_catalog.pg_class c ON c.oid = r.ev_class WHERE d.refobjid = (SELECT c2.oid FROM pg_catalog.pg_class c2 JOIN pg_catalog.pg_namespace n ON n.oid = c2.relnamespace WHERE n.nspname = $1 AND c2.relname = $2) LIMIT 1`,
    values: [schema, table],
  })
  const foreign = await db.query({
    text: `SELECT 1 FROM pg_catalog.pg_constraint con WHERE con.contype = 'f' AND con.confrelid = (SELECT c.oid FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2) AND con.conrelid <> con.confrelid LIMIT 1`,
    values: [schema, table],
  })
  if (views.rows?.length || foreign.rows?.length) throw new MaintenanceError('存在视图或外键依赖，结构维护暂不开放。')
  return []
}

/** PostgreSQL 没有 sql_mode；返回空串保持「预览时的会话参数」可比对。 */
export async function sqlMode() {
  return ''
}

export async function verifyIdentity() {}

export async function prepareDml(db, plan) {
  await db.query('BEGIN')
  // SET LOCAL 只在当前事务内生效，避免污染这条维护会话的后续操作。
  await db.query("SET LOCAL lock_timeout = '5s'")
  await db.query(`SELECT 1 FROM ${qualified(plan.schema, plan.table)} WHERE false`)
}

export async function executeDml(db, plan) {
  const result = await db.query({ text: plan.sql, values: plan.params })
  return Number(result.rowCount || 0)
}

export const commit = db => db.query('COMMIT')
export const rollback = db => db.query('ROLLBACK')

export async function prepareDdl(db, plan) {
  if (await sqlMode(db) !== plan.sqlMode) throw new MaintenanceError('会话参数已变化，请重新预览。')
  await db.query("SET lock_timeout = '5s'")
}

export const readDdl = (db, schema, table) => inspect(db, schema, table, true)
export const executeDdl = (db, text) => db.query(text)

export async function peekDdl(db, schema, table) {
  const result = await db.query(`SELECT 1 FROM ${qualified(schema, table)} LIMIT 0`)
  return result.rows?.[0]
}

export const open = credentials => postgresqlDialect.openMaintenance(credentials)
export const close = db => postgresqlDialect.destroy(db)

/** 管理性中断、连接断开与超时都无法证明 DDL 是否已提交。 */
export const isUncertainDdlError = error => {
  const code = String(error?.code || '')
  return /^50[0-9]{2}$/.test(code) || /^57P0[123]$/.test(code) || /TIMEOUT|CONNECTION|ECONN|EPIPE/i.test(code)
}
