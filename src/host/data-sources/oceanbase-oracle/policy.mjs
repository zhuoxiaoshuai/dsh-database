import { authorize as oracleAuthorize } from '../oracle/policy.mjs'
import { stripLeadingComments } from '../../../shared/sql-text.ts'

export { splitStatements } from '../oracle/policy.mjs'
export function extractExplainSql(sql) {
  return stripLeadingComments(sql).trim().replace(/;\s*$/, '').match(/^EXPLAIN\s+(?:EXTENDED\s+)?(SELECT\b[\s\S]*|WITH\b[\s\S]*)$/i)?.[1] || ''
}
export async function authorize(sql, schema) {
  const result = await oracleAuthorize(sql, schema)
  if (result.kind === 'select') return result
  if (!/^(?:INSERT|UPDATE|DELETE)\b/i.test(stripLeadingComments(sql)) || !result.targets?.length) {
    throw new Error('OceanBase Oracle 首版仅支持 SELECT、EXPLAIN 和普通 INSERT/UPDATE/DELETE；不支持 DDL 或 PL。')
  }
  return result
}
