import * as mysql from './mysql/policy.mjs'
import * as oceanbaseMysql from './oceanbase-mysql/policy.mjs'
import * as oracle from './oracle/policy.mjs'
import * as oceanbase from './oceanbase-oracle/policy.mjs'
import * as sqlite from './sqlite/policy.mjs'
import * as sqlserver from './sqlserver/policy.mjs'
import * as postgresql from './postgresql/policy.mjs'
import { mysqlQuote } from './mysql/sql-shared.mjs'
import { oracleQuote } from './oracle/sql-shared.mjs'
import { sqliteQuote } from './sqlite/sql-shared.mjs'
import { sqlserverQuote } from './sqlserver/sql-shared.mjs'
import { postgresQuote } from './postgresql/sql-shared.mjs'

const rules = new Map([
  ['mysql', { policy: mysql, quote: mysqlQuote }],
  ['oceanbase-mysql', { policy: oceanbaseMysql, quote: mysqlQuote }],
  ['oracle', { policy: oracle, quote: oracleQuote }],
  ['oceanbase-oracle', { policy: oceanbase, quote: oracleQuote }],
  ['sqlite', { policy: sqlite, quote: sqliteQuote }],
  ['sqlserver', { policy: sqlserver, quote: sqlserverQuote }],
  ['postgresql', { policy: postgresql, quote: postgresQuote }],
])

/** Pure SQL rules: importing this table never assembles a native Provider. */
export function getSqlRules(id) {
  const value = rules.get(id)
  if (!value) throw new Error(`不支持此数据库方言：${String(id || '')}`)
  return value
}
