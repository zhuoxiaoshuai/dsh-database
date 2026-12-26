import { authorize as oracleAuthorize } from '../oracle/policy.mjs'
import { stripLeadingComments } from '../../../shared/sql-text.ts'

export { splitStatements } from '../oracle/policy.mjs'
const IDENT = '(?:"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_$#]*)'
const DESCRIBE = new RegExp(`^(?:DESC|DESCRIBE)\\s+(${IDENT})(?:\\s*\\.\\s*(${IDENT}))?(?:\\s+(?:${IDENT}|%|\\*))?\\s*;?$`, 'i')
const SHOW_CREATE_TABLE = new RegExp(`^SHOW\\s+CREATE\\s+TABLE\\s+(${IDENT})(?:\\s*\\.\\s*(${IDENT}))?\\s*;?$`, 'i')
const ALTER_SESSION = /^ALTER\s+SESSION\s+SET\s+[A-Za-z_][A-Za-z0-9_$#]*\s*=\s*(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z0-9_.$#+-]+(?:\s+[A-Za-z0-9_.$#+-]+)*)\s*;?$/i
const CALL_STATS = /^CALL\s+(?:SYS\.)?DBMS_STATS\.GATHER_TABLE_STATS\s*\(([\s\S]*)\)\s*;?$/i
const identifier = raw => raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw.toUpperCase()
const shownTable = match => identifier(match[2] ?? match[1])
function balancedCall(text) {
  const match = text.match(CALL_STATS)
  if (!match || match[1].includes(';')) return false
  let depth = 0, quoted = false
  for (let index = 0; index < match[1].length; index += 1) {
    const char = match[1][index]
    if (quoted) {
      if (char === "'") {
        if (match[1][index + 1] === "'") index += 1
        else quoted = false
      }
      continue
    }
    if (char === "'") quoted = true
    else if (char === '(') depth += 1
    else if (char === ')') { depth -= 1; if (depth < 0) return false }
  }
  return !quoted && depth === 0
}

export function extractExplainSql(sql) {
  return stripLeadingComments(sql).trim().replace(/;\s*$/, '').match(/^EXPLAIN\s+(?:EXTENDED\s+)?(SELECT\b[\s\S]*|WITH\b[\s\S]*)$/i)?.[1] || ''
}
export async function authorize(sql, schema) {
  const text = stripLeadingComments(sql).trim().replace(/;\s*$/, '')
  // OB Oracle 的 DESCRIBE/ DESC 与 SHOW CREATE TABLE 是表结构辅助语句，只读，不等价于 DDL。
  const describe = text.match(DESCRIBE)
  if (describe) return { kind: 'select', tables: [shownTable(describe)], references: [], aliases: [], sql: text }
  const show = text.match(SHOW_CREATE_TABLE)
  if (show) return { kind: 'show', tables: [shownTable(show)], references: [], aliases: [], sql: text }
  // 统计信息维护需要先在会话内调整 ob_query_timeout 等参数，再由 DBMS_STATS 收集表统计。
  // 只放行这两个明确的维护形态，其它 ALTER/DDL/PL 仍按写入通道外的 DDL/PL 拒绝。
  if (ALTER_SESSION.test(text) || balancedCall(text)) return { kind: 'write', tables: [], references: [], aliases: [], sql: text }
  const result = await oracleAuthorize(sql, schema)
  if (result.kind === 'select') return result
  if (!/^(?:INSERT|UPDATE|DELETE)\b/i.test(text) || !result.targets?.length) {
    throw new Error('OceanBase Oracle 仅支持 SELECT、EXPLAIN、DESC/DESCRIBE、SHOW CREATE TABLE、ALTER SESSION SET、CALL DBMS_STATS.GATHER_TABLE_STATS 和普通 INSERT/UPDATE/DELETE；不支持其它 DDL 或 PL。')
  }
  return result
}
