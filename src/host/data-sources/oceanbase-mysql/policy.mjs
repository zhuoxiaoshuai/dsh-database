import { authorize as mysqlAuthorize, extractExplainSql, splitStatements } from '../mysql/policy.mjs'
import { stripLeadingComments } from '../../../shared/sql-text.ts'

export { extractExplainSql, splitStatements }

/** 集群拓扑语句会改动整个集群，不属于单库查询工具的操作面，显式拒绝。 */
const CLUSTER_STATEMENTS = [
  /^ALTER\s+SYSTEM\b/i,
  /^CREATE\s+TENANT\b/i,
  /^DROP\s+TENANT\b/i,
  /^ALTER\s+TENANT\b/i,
  /^CREATE\s+RESOURCE\s+(?:UNIT|POOL)\b/i,
  /^DROP\s+RESOURCE\s+(?:UNIT|POOL)\b/i,
  /^BOOTSTRAP\b/i,
  /^FLASHBACK\s+(?:TABLE|DATABASE|TENANT)\b/i,
]

export async function authorize(sql, schema) {
  const head = stripLeadingComments(String(sql || '')).trim()
  if (CLUSTER_STATEMENTS.some(pattern => pattern.test(head))) throw new Error('OceanBase MySQL 连接不支持集群级语句。')
  return mysqlAuthorize(sql, schema)
}
