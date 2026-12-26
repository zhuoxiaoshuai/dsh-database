import { recordTable, splitStatements, unverifiedStatement } from '../sql-policy-common.mjs'
import { skipRegion } from '../../../shared/sql-lex.ts'

export { splitStatements }

/**
 * 这些语句绕过 SQL 语义（文件读写、进程控制、扩展安装、复制通道），
 * 一律不给「已证明安全」的结论，交给数据库与人工判断。
 */
const FORBIDDEN = /\b(?:COPY|LISTEN|NOTIFY|UNLISTEN|LOAD|CREATE\s+EXTENSION|ALTER\s+SYSTEM|SET\s+ROLE|RESET\s+ROLE|DISCARD|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_terminate_backend|pg_cancel_backend|lo_import|lo_export|dblink)\b/i

/** 去掉字符串、引号标识符与注释，避免字面量里的关键字触发误判。 */
function executableText(sql) {
  let out = '', index = 0
  while (index < sql.length) {
    const region = skipRegion(sql, index, 'postgresql')
    if (region.kind !== null) {
      // 引号标识符要保留：它可能正是被禁止的函数名。
      out += region.kind === 'quotedIdent' ? sql.slice(index, region.index) : ' '.repeat(Math.max(1, region.index - index))
      index = Math.max(region.index, index + 1)
      continue
    }
    out += sql[index++]
  }
  return out
}

/** EXPLAIN [ ( 选项 ) ] [ ANALYZE ] [ VERBOSE ] <语句> 的内层语句。 */
export function extractExplainSql(sql) {
  const trimmed = String(sql || '').trim().replace(/;\s*$/, '')
  if (!/^EXPLAIN\b/i.test(trimmed)) return ''
  let rest = trimmed.slice('EXPLAIN'.length).trim()
  const options = rest.match(/^\([\s\S]*?\)\s*/)
  if (options) rest = rest.slice(options[0].length)
  for (let guard = 0; guard < 2; guard += 1) rest = rest.replace(/^(?:ANALYZE|ANALYSE|VERBOSE)\b\s*/i, '')
  return rest.trim()
}

const clean = sql => String(sql || '').trim().replace(/;\s*$/, '')

const WRITE_CTE = new Set(['insert', 'update', 'delete', 'merge', 'replace'])

/** `SELECT ... INTO <表>` 会建表并写入数据，解析器仍标成 select，必须按写处理。 */
function selectInto(node) {
  return node?.into?.type === 'into' && String(node.into.expr || '').trim() !== ''
}

/** 顶层 WITH 里的数据修改 CTE（INSERT/UPDATE/DELETE）同样不是只读。 */
function dataModifyingCte(node) {
  return (node?.with || []).some(cte => WRITE_CTE.has(String(cte?.stmt?.type || '').toLowerCase()))
}

/** 收集 FROM 里出现的基础表；CTE 名不算目标表，与 MySQL 策略同口径。 */
function collectTables(node, tables, inherited = new Set()) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectTables(item, tables, inherited)
    return
  }
  const scope = new Set(inherited)
  for (const cte of node.with || []) if (cte?.name?.value) scope.add(String(cte.name.value))
  for (const from of node.from || []) {
    if (from?.table && (from.db || !scope.has(String(from.table)))) tables.add(String(from.table))
  }
  // CTE 体与 FROM 里的子查询都要进去收表：否则表锁与只读判定对 WITH、派生表里的基表完全失效。
  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === 'object') collectTables(value, tables, scope)
  }
}

export async function authorize(sql, schema) {
  const text = clean(sql)
  if (FORBIDDEN.test(executableText(text))) return unverifiedStatement(text)
  const { default: mod } = await import('node-sql-parser')
  let root
  try {
    const parsed = new mod.Parser().astify(text, { database: 'Postgresql' })
    if (Array.isArray(parsed)) {
      if (parsed.length !== 1) return unverifiedStatement(text)
      root = parsed[0]
    } else root = parsed
  } catch {
    return unverifiedStatement(text)
  }
  if (!root?.type) return unverifiedStatement(text)
  const tables = new Set(), references = [], aliases = new Set()
  if (root.type === 'select') {
    if (selectInto(root) || dataModifyingCte(root)) return unverifiedStatement(text)
    collectTables(root, tables)
    return { kind: 'select', tables: [...tables].filter(Boolean), references, aliases, sql: text }
  }
  if (root.type === 'insert' || root.type === 'update' || root.type === 'delete') {
    const targets = [], seen = new Set()
    const visit = node => {
      if (!node || typeof node !== 'object') return
      for (const entry of Array.isArray(node) ? node : [node]) {
        if (entry?.table && typeof entry.table === 'string') {
          recordTable(tables, entry)
          const target = { schema: entry.db || schema, name: entry.table }
          const key = `${target.schema}\0${target.name}`
          if (!seen.has(key)) { seen.add(key); targets.push(target) }
        }
      }
    }
    visit(root.table)
    if (root.type === 'delete') visit(root.from)
    collectTables(root, tables)
    return { kind: 'write', tables: [...tables].filter(Boolean), targets, references, aliases, sql: text }
  }
  return unverifiedStatement(text)
}
