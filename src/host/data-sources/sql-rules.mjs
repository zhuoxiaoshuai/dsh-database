import * as mysql from './mysql/policy.mjs'
import * as oracle from './oracle/policy.mjs'
import * as oceanbase from './oceanbase-oracle/policy.mjs'
import { mysqlQuote } from './mysql/sql-shared.mjs'
import { oracleQuote } from './oracle/sql-shared.mjs'

const rules = new Map([
  ['mysql', { policy: mysql, quote: mysqlQuote }],
  ['oracle', { policy: oracle, quote: oracleQuote }],
  ['oceanbase-oracle', { policy: oceanbase, quote: oracleQuote }],
])

/** Pure SQL rules: importing this table never assembles a native Provider. */
export function getSqlRules(id) {
  const value = rules.get(id)
  if (!value) throw new Error(`不支持此数据库方言：${String(id || '')}`)
  return value
}
