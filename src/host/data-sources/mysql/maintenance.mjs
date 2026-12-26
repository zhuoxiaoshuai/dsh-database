import { DML_PRIVILEGES, MaintenanceError, maintenancePrivileges } from '../maintenance-error.mjs'
import { read } from './catalog.mjs'
import { mysqlDialect, sql } from './driver.mjs'
import { retryPdTimeout, canFallbackToShow } from './transient.mjs'
import { likeLiteral } from './catalog-statement.mjs'

const isTidb = version => /-TiDB-/i.test(String(version || ''))

/** 字典不可用时的替代路径：SHOW FULL TABLES 只给类型，普通表按 TiDB 语义视为 InnoDB。 */
async function describeFromShow(connection, schema, table) {
  const [rows] = await connection.query(`SHOW FULL TABLES FROM ${sql.quote(schema)} LIKE ${likeLiteral(table)}`)
  const row = (rows || [])[0]
  if (!row) return undefined
  const type = String(row.Table_type ?? Object.entries(row).find(([key]) => key !== 'Table_type')?.[1] ?? '')
  // 字典不可用时拿不到引擎，交给数据库在执行阶段判定。
  return { ENGINE: type === 'VIEW' ? '' : 'InnoDB', TABLE_TYPE: type }
}

/**
 * 取对象类型与引擎。TiDB 4.0 上 information_schema.TABLES 可能直接查不出来（PD 超时），
 * 版本命中时直接走 SHOW FULL TABLES；否则顺序是「PD 重试一次 -> 仍失败则降级 SHOW」。
 * 权限/断连不降级，如实上抛。
 */
async function describeTarget(connection, schema, table, serverVersion = '') {
  if (isTidb(serverVersion)) return describeFromShow(connection, schema, table)
  try {
    const [[target]] = await retryPdTimeout(() => connection.execute('SELECT ENGINE,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?', [schema, table]))
    return target
  } catch (error) {
    if (!canFallbackToShow(error)) throw error
    return describeFromShow(connection, schema, table)
  }
}

export async function inspect(connection, schema, table, allowMissing, serverVersion = '') {
  const target = await describeTarget(connection, schema, table, serverVersion)
  if (!target) {
    if (!allowMissing) throw new MaintenanceError('维护仅支持已确认的 InnoDB 普通表或可更新视图。')
    return { columns: [], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] }, primaryKeys: [] }
  }
  const view = target.TABLE_TYPE === 'VIEW'
  if (!view && target.TABLE_TYPE !== 'BASE TABLE') throw new MaintenanceError('维护仅支持已确认的 InnoDB 普通表或可更新视图。')
  if (view) {
    // 视图能否写入交给数据库判定：不可写时给出可读原因，而不是让入口直接消失。
    // VIEWS 同样属于可能不可用的字典；TiDB 上直接跳过，读不到时由执行阶段拒绝。
    let updatable = ''
    if (!isTidb(serverVersion)) {
      try {
        const [[rights]] = await retryPdTimeout(() => connection.execute('SELECT IS_UPDATABLE FROM information_schema.VIEWS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?', [schema, table]))
        updatable = String(rights?.IS_UPDATABLE || '').toUpperCase()
      } catch (error) {
        if (error?.cancelled) throw error
      }
    }
    if (updatable && updatable !== 'YES') throw new MaintenanceError('该视图不可更新，数据库不允许通过该视图写入。')
  } else if (target.ENGINE && target.ENGINE !== 'InnoDB') throw new MaintenanceError('维护仅支持已确认的 InnoDB 普通表或可更新视图。')
  const metadata = await read(connection, { kind: 'table', schema, table })
  // 视图没有索引字典，SHOW INDEX 只会得到空结果；显式标记为已确认的空字典，避免被误判成字典缺失。
  metadata.indexes = view ? { status: 'actual', values: [] } : (await read(connection, { kind: 'indexes', schema, table })).indexes
  metadata.constraints = { status: 'actual', values: [] }
  if (view) metadata.isView = true
  return metadata
}

const MYSQL_ACCOUNT = /^(?:[A-Za-z0-9_.$%-]+|`(?:[^`]|``)+`|'(?:[^']|'')+'|"(?:[^"]|"")+")(?:@(?:[A-Za-z0-9_.$%-]+|`(?:[^`]|``)+`|'(?:[^']|'')+'|"(?:[^"]|"")+"))?$/
const accountKey = value => String(value || '').replaceAll('`', '').replaceAll("'", '').replaceAll('"', '').toLowerCase()

function splitAccounts(value) {
  const result = []
  let start = 0, quote = ''
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if (quote) {
      if (char === quote) {
        if (value[index + 1] === quote) index++
        else quote = ''
      }
    } else if (['`', "'", '"'].includes(char)) quote = char
    else if (char === ',') { result.push(value.slice(start, index).trim()); start = index + 1 }
  }
  if (quote) return []
  result.push(value.slice(start).trim())
  return result.filter(Boolean)
}

function parseGrants(rows, schemaName, tableName, allowed) {
  const roles = new Set()
  let unresolved = false
  for (const row of rows || []) {
    const text = typeof row === 'string' ? row : String(Object.values(row || {})[0] || '')
    const direct = text.match(/^GRANT\s+(.+?)\s+ON\s+(.+?)\s+TO\s+/i)
    if (direct) {
      const raw = direct[1].trim().toUpperCase()
      if (raw === 'USAGE' || raw === 'PROXY') continue
      const scope = direct[2].replaceAll('`', '').replaceAll('"', '').replaceAll("'", '').toLowerCase()
      if (scope !== '*.*' && scope !== `${schemaName}.*` && scope !== `${schemaName}.${tableName}`) continue
      const granted = (raw === 'ALL PRIVILEGES' || raw === 'ALL')
        ? DML_PRIVILEGES : raw.split(',').map(value => value.trim().replace(/\s*\(.*\)$/, ''))
      for (const privilege of granted) if (DML_PRIVILEGES.includes(privilege)) allowed.add(privilege)
      continue
    }
    const roleGrant = text.match(/^GRANT\s+(.+?)\s+TO\s+(.+?)(?:\s+WITH\s+ADMIN\s+OPTION)?$/i)
    if (roleGrant) {
      const accounts = splitAccounts(roleGrant[1])
      if (!accounts.length || accounts.some(account => !MYSQL_ACCOUNT.test(account))) unresolved = true
      for (const account of accounts) if (MYSQL_ACCOUNT.test(account)) roles.add(account)
      continue
    }
    if (/^GRANT\b/i.test(text)) unresolved = true
  }
  return { roles, unresolved }
}

export function privileges(connection, schema, table) {
  return retryPdTimeout(() => privilegesOnce(connection, schema, table))
}

async function privilegesOnce(connection, schema, table) {
  const [rows] = await connection.query('SHOW GRANTS FOR CURRENT_USER')
  const allowed = new Set()
  const granted = parseGrants(rows, schema.toLowerCase(), table.toLowerCase(), allowed)
  let unresolved = granted.unresolved
  if (granted.roles.size) {
    let active
    try {
      const [roleRows] = await connection.query('SELECT CURRENT_ROLE() AS role')
      active = new Map()
      for (const row of roleRows || []) {
        const value = typeof row === 'string' ? row : Object.values(row || {})[0]
        for (const account of splitAccounts(String(value ?? ''))) {
          if (account && !['NONE'].includes(account.toUpperCase())) active.set(accountKey(account), account)
        }
      }
    } catch {
      unresolved = true
    }
    if (active) {
      const exactRoles = new Map([...granted.roles].map(role => [accountKey(role), role]))
      const visited = new Set()
      const visit = async role => {
        const key = accountKey(role)
        if (visited.has(key)) return
        visited.add(key)
        if (!MYSQL_ACCOUNT.test(role)) { unresolved = true; return }
        let roleRows
        try { [roleRows] = await connection.query(`SHOW GRANTS FOR ${role}`) }
        catch { unresolved = true; return }
        const parsed = parseGrants(roleRows, schema.toLowerCase(), table.toLowerCase(), allowed)
        if (parsed.unresolved) unresolved = true
        for (const child of parsed.roles) await visit(child)
      }
      for (const [key, account] of active) await visit(exactRoles.get(key) || account)
    }
  }
  return maintenancePrivileges(allowed, unresolved)
}

const missingDictionaryTable = (error, name) => {
  const code = String(error?.code || '').toUpperCase()
  const message = String(error?.message || '')
  return message.toLowerCase().includes(name.toLowerCase())
    && (code === 'ER_NO_SUCH_TABLE' || code === 'ER_UNKNOWN_TABLE' || error?.errno === 1146 || error?.errno === 1109)
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function viewReferencesTable(definition, schema, table) {
  const text = String(definition || '').toLowerCase()
  const schemaText = escapeRegExp(schema.toLowerCase())
  const tableText = escapeRegExp(table.toLowerCase())
  const qualified = new RegExp(`(?:\`${schemaText}\`|${schemaText})\\s*\\.\\s*(?:\`${tableText}\`|${tableText})(?![a-z0-9_$])`, 'i')
  const bare = new RegExp(`(?:\`${tableText}\`|\\b${tableText}\\b)(?![a-z0-9_$])`, 'i')
  return qualified.test(text) || bare.test(text)
}

async function dependentViews(db, schema, table) {
  try {
    const [views] = await db.execute('SELECT VIEW_NAME FROM information_schema.VIEW_TABLE_USAGE WHERE TABLE_SCHEMA=? AND TABLE_NAME=? LIMIT 1', [schema, table])
    return views || []
  } catch (error) {
    if (!missingDictionaryTable(error, 'VIEW_TABLE_USAGE')) throw error
  }
  // MySQL 5.7 / 部分 OceanBase 版本没有 VIEW_TABLE_USAGE，退回 VIEWS 定义做包含性核验。
  try {
    const [views] = await db.query('SELECT TABLE_NAME AS name, VIEW_DEFINITION AS definition FROM information_schema.VIEWS WHERE TABLE_SCHEMA=? AND VIEW_DEFINITION LIKE ?', [schema, `%${table}%`])
    return (views || [])
      .filter(row => viewReferencesTable(row?.definition ?? row?.VIEW_DEFINITION, schema, table))
      .slice(0, 1)
  } catch (error) {
    if (missingDictionaryTable(error, 'VIEWS')) throw new MaintenanceError('无法核验视图依赖，结构维护暂不开放。')
    throw error
  }
}

export async function dependencies(db, schema, table, creating = false) {
  if (creating) return []
  const [foreign] = await db.execute('SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME=? LIMIT 1', [schema, table])
  const views = await dependentViews(db, schema, table)
  const [routines] = await db.query("SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA NOT IN ('mysql','sys','performance_schema','information_schema') LIMIT 1")
  if (foreign.length || views.length || routines.length) throw new MaintenanceError('存在外键、视图或无法完整核验的例程依赖，结构维护暂不开放。')
  return []
}

export async function sqlMode(db) {
  return String((await db.query('SELECT @@SESSION.sql_mode AS mode'))[0][0].mode)
}

export async function verifyIdentity() {}

export async function prepareDml(db, plan) {
  const target = `${sql.quote(plan.schema)}.${sql.quote(plan.table)}`
  await db.query('SET SESSION innodb_lock_wait_timeout=5')
  await db.beginTransaction()
  await db.query(`SELECT 1 FROM ${target} WHERE 1=0`)
}

export async function executeDml(db, plan) {
  const [result] = await db.execute(plan.sql, plan.params)
  return Number(result.affectedRows)
}

/**
 * 批量 DML 单次往返：预览里的多条语句原样拼成一次多语句提交，逐条返回影响行数。
 * NO_BACKSLASH_ESCAPES 下客户端转义可能失真，回退到预处理逐条执行。
 */
export async function executeDmlBatch(db, statements) {
  if (/NO_BACKSLASH_ESCAPES/i.test(await sqlMode(db))) {
    const counts = []
    for (const statement of statements) {
      const [result] = await db.execute(statement.sql, statement.params || [])
      counts.push(Number(result.affectedRows))
    }
    return counts
  }
  const [results] = await db.query(
    statements.map(statement => statement.sql).join(';\n'),
    statements.flatMap(statement => statement.params || []),
  )
  if (!Array.isArray(results) || results.length !== statements.length) {
    throw new MaintenanceError('批量执行返回结果数量异常，本次已回滚；请保留草稿并刷新。')
  }
  return results.map(result => Number(result?.affectedRows))
}

export const commit = db => db.commit()
export const rollback = db => db.rollback()

export async function prepareDdl(db, plan) {
  if (await sqlMode(db) !== plan.sqlMode) throw new MaintenanceError('会话 SQL 模式已变化，请重新预览。')
  await db.query('SET SESSION lock_wait_timeout=5')
  await db.query('SET SESSION innodb_lock_wait_timeout=5')
}

export const readDdl = (db, schema, table, serverVersion = '') => inspect(db, schema, table, true, serverVersion)
export const executeDdl = (db, text) => db.query(text)
export async function peekDdl(db, schema, table) {
  return (await db.query(`SELECT 1 FROM ${sql.quote(schema)}.${sql.quote(table)} LIMIT 1`))[0]
}

export const open = credentials => mysqlDialect.openMaintenance(credentials)
export const close = db => mysqlDialect.destroy(db)
export const isUncertainDdlError = error => /TIMEOUT|CONNECTION|PROTOCOL|ECONN|EPIPE/i.test(String(error?.code || ''))
