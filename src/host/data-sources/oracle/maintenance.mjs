import { createHash } from 'node:crypto'
import { hydrateOracleBinds, encodeOracleScalar, digestOracleObject } from './values.mjs'
import { oracleValues } from './resources.mjs'
import { DML_PRIVILEGES, MaintenanceError, maintenancePrivileges } from '../maintenance-error.mjs'
import { oracleIdentityMatches } from './connection.mjs'
import { oracleFetchTypeHandler } from './temporal.mjs'
import { read } from './catalog.mjs'
import { oracleDialect, sql } from './driver.mjs'

/** 读取视图各列的写入权限；字典不可读时给出可读原因，而不是让入口直接消失。 */
async function viewColumnRights(connection, schema, table) {
  let result
  try {
    result = await connection.execute('SELECT column_name,insertable,updatable,deletable FROM all_updatable_columns WHERE owner=:1 AND table_name=:2', [schema, table])
  } catch {
    throw new MaintenanceError('无法确认该视图是否可更新（无权读取 ALL_UPDATABLE_COLUMNS），暂不开放维护。')
  }
  const rights = {}
  for (const row of result.rows || []) {
    const cells = Array.isArray(row) ? row : ['COLUMN_NAME', 'INSERTABLE', 'UPDATABLE', 'DELETABLE'].map(key => row[key] ?? row[key.toLowerCase()])
    const [name, insertable, updatable, deletable] = cells
    if (name) rights[String(name).toLowerCase()] = {
      insertable: String(insertable).toUpperCase() === 'YES',
      updatable: String(updatable).toUpperCase() === 'YES',
      deletable: String(deletable).toUpperCase() === 'YES',
    }
  }
  if (!Object.keys(rights).length) throw new MaintenanceError('该视图没有可写列，数据库不允许通过该视图写入。')
  return rights
}

export async function inspect(connection, schema, table, allowMissing = false) {
  const target = await connection.execute("SELECT table_name FROM all_tables WHERE owner=:1 AND table_name=:2 AND temporary='N' AND nested='NO' AND secondary='N'", [schema, table])
  if (!target.rows.length) {
    if (allowMissing) return read(connection, { kind: 'table', schema, table, refresh:true })
    // 视图交给数据库判定：可更新视图允许进入维护，列级写入权限由 ALL_UPDATABLE_COLUMNS 决定。
    const view = await connection.execute('SELECT view_name FROM all_views WHERE owner=:1 AND view_name=:2', [schema, table])
    if (!view.rows.length) throw new MaintenanceError('目标不是已验证的普通表。')
    const rights = await viewColumnRights(connection, schema, table)
    const metadata = await read(connection, { kind: 'table', schema, table, refresh:true })
    metadata.viewColumnRights = rights
    metadata.isView = true
    return metadata
  }
  return read(connection, { kind: 'table', schema, table, refresh:true })
}

const oracleCell = (row, index, name) => Array.isArray(row) ? row[index] : row[name] ?? row[name.toLowerCase()]
const unknownPrivileges = reason => ({ insert: 'unknown', update: 'unknown', delete: 'unknown', reason })

export async function privileges(connection, schema, table, credentials) {
  const allowAll = { insert: true, update: true, delete: true }
  const owner = String(schema).toUpperCase()
  const current = String(credentials.user || credentials.username || '').toUpperCase()
  if (current && current === owner) return allowAll
  const tableName = String(table).toUpperCase()
  const allowed = new Set()
  let unresolved = false
  try {
    const result = await connection.execute(
      "SELECT privilege FROM all_tab_privs WHERE owner=:1 AND table_name=:2 AND grantee IN (USER,'PUBLIC') AND privilege IN ('INSERT','UPDATE','DELETE')",
      [owner, tableName],
    )
    for (const row of result.rows || []) allowed.add(String(oracleCell(row, 0, 'PRIVILEGE')).toUpperCase())
  } catch {
    return unknownPrivileges('无法读取直接授予或 PUBLIC 对象权限，维护权限暂无法确认。')
  }
  if (DML_PRIVILEGES.every(privilege => allowed.has(privilege))) return allowAll

  let roles
  try {
    const result = await connection.execute('SELECT role FROM session_roles')
    roles = [...new Set((result.rows || []).map(row => String(oracleCell(row, 0, 'ROLE')).toUpperCase()).filter(role => role && role !== 'PUBLIC'))]
  } catch {
    unresolved = true
  }
  const visited = new Set()
  for (const role of roles || []) {
    const queue = [role]
    while (queue.length) {
      const currentRole = queue.shift()
      if (visited.has(currentRole)) continue
      visited.add(currentRole)
      try {
        const result = await connection.execute(
          'SELECT privilege FROM role_tab_privs WHERE owner=:1 AND table_name=:2 AND role=:3 AND privilege IN (\'INSERT\',\'UPDATE\',\'DELETE\')',
          [owner, tableName, currentRole],
        )
        for (const row of result.rows || []) allowed.add(String(oracleCell(row, 0, 'PRIVILEGE')).toUpperCase())
      } catch {
        unresolved = true
      }
      try {
        const result = await connection.execute('SELECT granted_role FROM role_role_privs WHERE role=:1', [currentRole])
        for (const row of result.rows || []) {
          const inherited = String(oracleCell(row, 0, 'GRANTED_ROLE')).toUpperCase()
          if (inherited && inherited !== 'PUBLIC' && !visited.has(inherited)) queue.push(inherited)
        }
      } catch {
        unresolved = true
      }
    }
  }
  return maintenancePrivileges(allowed, unresolved)
}

export async function dependencies(db, schema, table, creating = false) {
  if (creating) return []
  const dependent = await db.execute("SELECT name,type FROM dba_dependencies WHERE referenced_owner=:1 AND referenced_name=:2 AND type NOT IN ('INDEX') FETCH FIRST 1 ROWS ONLY", [schema, table])
  const foreign = await db.execute('SELECT c.constraint_name FROM dba_constraints c JOIN dba_constraints p ON p.owner=c.r_owner AND p.constraint_name=c.r_constraint_name WHERE p.owner=:1 AND p.table_name=:2 FETCH FIRST 1 ROWS ONLY', [schema, table])
  if (dependent.rows.length || foreign.rows.length) throw new MaintenanceError('目标存在已声明依赖，暂不开放结构维护。')
  return []
}

export const sqlMode = async () => ''

export async function verifyIdentity(db, credentials) {
  if (!await oracleIdentityMatches(db, credentials.identity)) throw new MaintenanceError('数据库实例或账号已变化，审批失效。')
}

export async function prepareDml(db, plan) {
  const target = `${sql.quote(plan.schema)}.${sql.quote(plan.table)}`
  await db.execute(`LOCK TABLE ${target} IN ROW EXCLUSIVE MODE NOWAIT`)
}

export async function executeDml(db, plan) {
  for(const check of plan.valueChecks || []) {
    const keys=await hydrateOracleBinds(db,check.params)
    const oracle=(await import('oracledb')).default
    const result=await db.execute(check.sql,keys.values,{fetchTypeHandler:oracleFetchTypeHandler(oracle)})
    if(result.rows?.length!==1)throw new MaintenanceError('原记录已变化，请刷新。')
    const value=result.rows[0][0]
    if(value===null){if(check.digest!==null)throw new MaintenanceError('原字段已变化，请刷新。');continue}
    const hash=createHash('sha256')
    if(value && typeof value==='object' && !(value instanceof Uint8Array) && typeof value.getData!=='function'){if((await digestOracleObject(value)).sha256!==check.digest)throw new MaintenanceError('原对象已被其他操作修改，请刷新。');continue}
    if(check.type==='BFILE'){hash.update(JSON.stringify(value.getDirFileName()));await value.close().catch(()=>{})}
    else if(value && typeof value.getData==='function') {
      try {let offset=1,bytes=0;while(offset<=value.length){const part=await value.getData(offset,Math.min(65536,value.length-offset+1));const data=Buffer.isBuffer(part)?part:Buffer.from(part);bytes+=data.length;if(bytes>256*1024*1024)throw new MaintenanceError('旧字段超过并发校验上限。');hash.update(data);offset+=Buffer.isBuffer(part)?part.length:part.length}}finally{await value.close().catch(()=>{})}
    } else if(value instanceof Uint8Array)hash.update(value)
    else hash.update(encodeOracleScalar(value,{type:check.type}))
    if(hash.digest('hex')!==check.digest)throw new MaintenanceError('原字段已被其他操作修改，请刷新后重新审批。')
  }
  const binds=await hydrateOracleBinds(db,plan.params,oracleValues,plan.connectionId)
  try {const result=await db.execute(plan.sql,binds.values,{autoCommit:false});return Number(result.rowsAffected)}
  finally {await binds.close()}
}

export const commit = db => db.commit()
export const rollback = db => db.rollback()

export async function prepareDdl(db) { await db.execute('ALTER SESSION SET DDL_LOCK_TIMEOUT=5') }
export const readDdl = (db, schema, table) => read(db, { kind: 'table', schema, table })
export const executeDdl = (db, text) => db.execute(text)
export async function peekDdl(db, schema, table) {
  return (await db.execute(`SELECT 1 FROM ${sql.quote(schema)}.${sql.quote(table)} FETCH FIRST 1 ROWS ONLY`)).rows
}

export async function open(credentials) {
  const db = await oracleDialect.openMaintenance(credentials)
  return db
}
export const close = db => oracleDialect.destroy(db)
export const isUncertainDdlError = error => /TIMEOUT|CONNECTION|ECONN|EPIPE|NJS-0(03|40|500)|DPI-|ORA-031|ORA-121|ORA-125/i.test(String(error?.code || ''))
