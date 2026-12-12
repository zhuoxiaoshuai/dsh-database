import { skipRegion } from '../../../shared/sql-lex.ts'
import { recordTable, splitStatements as splitCommon, unverifiedStatement } from '../sql-policy-common.mjs'
import { splitGoBatches, stripGoBatches } from './sql-shared.mjs'

/** GO 是客户端批分隔符，先按 GO 切批，再按公共词法切分每条语句。 */
export function splitStatements(sql) {
  return splitGoBatches(sql)
    .flatMap(part => splitCommon(part, 'sqlserver'))
    .map(part => part.trim())
    .filter(Boolean)
}

export function extractExplainSql(sql) {
  const trimmed = String(sql).trim().replace(/;\s*$/, '')
  const match = trimmed.match(/^EXPLAIN\s+([\s\S]+)$/i)
  return match ? match[1].trim() : ''
}

/** 去掉字符串、注释与引用标识符，只留可判定的结构文本。 */
function executableText(sql) {
  let out = ''
  for (let index = 0; index < sql.length;) {
    const region = skipRegion(sql, index, 'sqlserver')
    if (region.kind) {
      out += ' '.repeat(Math.max(1, region.index - index))
      index = Math.max(region.index, index + 1)
      continue
    }
    out += sql[index]
    index += 1
  }
  return out
}

/** 这些语句在 SQL Server 上没有可证明的只读/可控语义，直接拒绝而不是降级成写入审批。 */
const DENY = [
  /\bUSE\b/i,
  /\bEXEC(?:UTE)?\b/i,
  /\bOPENROWSET\s*\(/i,
  /\bOPENDATASOURCE\s*\(/i,
  /\bOPENQUERY\s*\(/i,
  /\bBULK\s+INSERT\b/i,
  /\bDBCC\b/i,
  /\bBACKUP\s+(?:DATABASE|LOG|CERTIFICATE)\b/i,
  /\bRESTORE\s+(?:DATABASE|LOG)\b/i,
  /\bRECONFIGURE\b/i,
  /\bWAITFOR\b/i,
  /\bSHUTDOWN\b/i,
  /\bKILL\s+\d+/i,
  /\b(?:CREATE|ALTER|DROP)\s+LOGIN\b/i,
  /\bGRANT\b|\bREVOKE\b|\bDENY\b/i,
  /\bxp_cmdshell\b/i,
  /\bsp_configure\b/i,
]
/** 写语句里出现临时表直接拒绝：临时表生命周期与归属无法在预览阶段确认。 */
const TEMP_TABLE = /(^|[^\w])#{1,2}[A-Za-z_]/i

export async function authorize(sql, schema) {
  const text = String(sql || '')
  const executable = executableText(text)
  if (DENY.some(pattern => pattern.test(executable))) throw new Error('SQL Server 不允许执行该语句。')
  if (/\bINTO\s+[A-Za-z_[]/i.test(executable) && /^\s*SELECT\b/i.test(executable)) return unverifiedStatement(sql)
  if (TEMP_TABLE.test(executable) && !/^\s*SELECT\b/i.test(executable)) throw new Error('SQL Server 不允许操作临时表。')

  let root
  try {
    const { default: mod } = await import('node-sql-parser')
    root = new mod.Parser().astify(text, { database: 'TransactSQL' })
    if (Array.isArray(root)) {
      if (root.length !== 1) return unverifiedStatement(sql)
      root = root[0]
    }
  } catch {
    return unverifiedStatement(sql)
  }
  if (!root?.type) return unverifiedStatement(sql)

  const tables = new Set(), references = [], aliases = new Set()
  if (root.type === 'select') {
    // TransactSQL 解析器对普通 SELECT 也会给出空的 into 占位，只有带 keyword 才是真正的 SELECT INTO。
    if (root.into?.keyword) return unverifiedStatement(sql)
    const walk = (node, inherited = new Set()) => {
      if (!node || typeof node !== 'object') return
      const scope = new Set(inherited)
      for (const cte of node.with || []) if (cte?.name?.value) scope.add(cte.name.value)
      for (const from of node.from || []) if (from?.table && (from.db || !scope.has(from.table))) recordTable(tables, from)
      for (const value of Object.values(node)) {
        if (typeof value === 'object') Array.isArray(value) ? value.forEach(child => walk(child, scope)) : walk(value, scope)
      }
    }
    walk(root)
    return { kind: 'select', tables: [...tables].filter(Boolean), references, aliases, sql: text.trim().replace(/;\s*$/, '') }
  }
  if (root.type === 'insert' || root.type === 'update' || root.type === 'delete' || root.type === 'merge') {
    const source = root.type === 'delete'
      ? [...(Array.isArray(root.table) ? root.table : root.table ? [root.table] : []), ...(Array.isArray(root.from) ? root.from : [])]
      : root.table
    const targets = [], seen = new Set()
    for (const item of Array.isArray(source) ? source : source ? [source] : []) {
      if (!item?.table) continue
      recordTable(tables, item)
      const target = { schema: item.db || schema, name: item.table }
      const key = `${target.schema}\0${target.name}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push(target)
    }
    for (const from of root.from || []) if (from?.table) recordTable(tables, from)
    return { kind: 'write', tables: [...tables].filter(Boolean), targets, references, aliases, sql: text.trim().replace(/;\s*$/, '') }
  }
  return unverifiedStatement(sql)
}
