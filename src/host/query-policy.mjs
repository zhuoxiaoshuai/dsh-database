// @ts-check
import { getSqlRules } from './data-sources/sql-rules.mjs'
import { aliasesOf, guard, splitStatements as splitCommonStatements, unverifiedStatement } from './data-sources/sql-policy-common.mjs'

/** @typedef {import('../shared/workbench.ts').Dialect} Dialect */

/**
 * 对象标识符的校验选项：先按 Host 规则校验，再走数据源的纯引号规则。
 * @typedef {{
 *   maxLength?: number,
 *   maxBytes?: number,
 *   rejectNul?: boolean,
 *   rejectControls?: boolean,
 *   requireNonWhitespace?: boolean,
 *   errorMessage?: string,
 * }} QuoteOptions
 */

/**
 * 逐段授权的产物。`aliases` 在多段合并时是去重后的 Set，单段时沿用 policy 的原样。
 * @typedef {{
 *   kind: 'select' | 'write' | 'explain' | 'show',
 *   tables: string[],
 *   references: unknown[],
 *   aliases: Set<string> | unknown[],
 *   sql: string,
 *   targets?: { schema: string, name: string }[],
 *   targetSql?: string,
 * }} AuthorizedStatement
 */

/**
 * @param {string} sql
 * @param {Dialect} [dialect]
 * @returns {string[]}
 */
export function splitStatements(sql, dialect) {
  return dialect ? getSqlRules(dialect).policy.splitStatements(sql, dialect) : splitCommonStatements(sql)
}

// Not the same helper as shared/workbench.ts's quoteIdentifier: that one only
// quotes through the dialect capabilities. This is the Host entry that validates
// the identifier first and then uses the pure source quoting rule.
/**
 * @param {Dialect} dialect
 * @param {unknown} value
 * @param {QuoteOptions} [options]
 * @returns {string}
 */
export function quoteIdentifier(dialect, value, options = {}) {
  const {
    maxLength,
    maxBytes,
    rejectNul = false,
    rejectControls = false,
    requireNonWhitespace = false,
    errorMessage = '对象名称无效。',
  } = options
  if (
    (maxLength !== undefined && (typeof value !== 'string' || !value || value.length > maxLength))
    || (maxBytes !== undefined && (typeof value !== 'string' || Buffer.byteLength(value) > maxBytes))
    || (rejectNul && (typeof value !== 'string' || value.includes('\0')))
    || (rejectControls && (typeof value !== 'string' || /[\0-\x1f]/.test(value)))
    || (requireNonWhitespace && (typeof value !== 'string' || !value.trim()))
  ) throw new Error(errorMessage)
  if (typeof value !== 'string') throw new Error(errorMessage)
  return getSqlRules(dialect).quote(value)
}

/**
 * @param {Dialect} dialect
 * @param {string} sql
 * @param {string} schema
 * @returns {Promise<AuthorizedStatement>}
 */
export async function authorizeStatement(dialect, sql, schema) {
  const policy = getSqlRules(dialect).policy
  guard(sql, schema)
  const parts = splitStatements(sql, dialect)
  if (parts.length > 1) {
    /** @type {AuthorizedStatement[]} */
    const authorized = []
    for (const part of parts) authorized.push(await authorizeStatement(dialect, part, schema))
    const writes = authorized.filter(item => item.kind === 'write')
    const tables = [...new Set(authorized.flatMap(item => item.tables || []))]
    const references = authorized.flatMap(item => item.references || [])
    const aliases = new Set(authorized.flatMap(item => aliasesOf(item.aliases)))
    const sqlText = sql.trim().replace(/;\s*$/, '')
    if (writes.length) {
      return { kind: 'write', tables, targets: writes.flatMap(item => item.targets || []), references, aliases, sql: sqlText }
    }
    if (authorized.every(item => item.kind === 'explain')) {
      return { kind: 'explain', tables, references, aliases, sql: sqlText, targetSql: authorized[0].targetSql }
    }
    if (authorized.every(item => item.kind === 'show')) {
      return { kind: 'show', tables, references, aliases, sql: sqlText }
    }
    return { kind: 'select', tables, references, aliases, sql: sqlText }
  }
  /** @type {unknown[]} */
  const references = []
  /** @type {Set<string>} */
  const aliases = new Set()
  const leading = sql.trim().replace(/^--[\s\S]*?\n/, '').trim()
  // EXPLAIN preserves its intent; only a fully authorized SELECT may run.
  if (/^EXPLAIN\s/i.test(leading)) {
    const innerSql = policy.extractExplainSql(sql)
    if (innerSql) {
      const inner = await authorizeStatement(dialect, innerSql, schema)
      if (inner.kind === 'select') return { kind: 'explain', tables: inner.tables, references, aliases, sql: sql.trim().replace(/;\s*$/, ''), targetSql: innerSql }
      return /** @type {AuthorizedStatement} */ (unverifiedStatement(sql))
    }
  }
  return /** @type {AuthorizedStatement} */ (await policy.authorize(sql, schema))
}

// 兼容遗留：browse / AI 路径仅读，强制 SELECT。
/**
 * @param {Dialect} dialect
 * @param {string} sql
 * @param {string} schema
 * @returns {Promise<AuthorizedStatement>}
 */
export async function authorizeSelect(dialect, sql, schema) {
  const result = await authorizeStatement(dialect, sql, schema)
  if (result.kind !== 'select') throw new Error('只允许单条 SELECT。')
  return result
}
