// SQLite 策略：读放行，写分类。连接级只读锁与环境权限由执行层判定，这里只负责
// 把语句归成 select / explain / write，并给出写目标供宿主在写入前确认对象类型。
import { splitSqliteScript } from './sql-shared.mjs'

/** 拆分 SQLite 脚本：触发器体必须整条保留，不能按体内的 `;` 切开。 */
export function splitStatements(sql) {
  return splitSqliteScript(sql)
}

/** 只读起点：这些语句不会改文件。 */
const READ_ONLY_START = /^(?:SELECT|VALUES|TABLE)\b/i
/** WITH 既可能引导查询也可能引导写入，必须继续检查主动词。 */
const WITH_START = /^WITH\b/i
const PRAGMA_START = /^PRAGMA\b/i
/** 任何写/事务关键字都视为不可证明只读；宁可多拒，也不把写语句放进只读通道。 */
const WRITE_KEYWORD = /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i
/** 注释、字符串与引号标识符都不参与关键字判定，避免把字面量里的 "delete" 当成写语句。 */
const NOISE = /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\//g
/** 只剥字符串与注释，保留引号标识符：写目标表名要从这里取。 */
const STRINGS = /'(?:''|[^'])*'|--[^\r\n]*|\/\*[\s\S]*?\*\//g

const DEFAULT_SCHEMA = 'main'
const IDENT = '(?:"(?:[^"]|"")*"|\\[[^\\]]*\\]|`(?:[^`]|``)*`|[A-Za-z_][A-Za-z0-9_$]*)'
const TARGET = `(${IDENT})(?:\\s*\\.\\s*(${IDENT}))?`
const DML_HEAD = /\b(?:INSERT|REPLACE|UPDATE|DELETE)\b/i
const DML_TARGETS = {
  INSERT: new RegExp(`^INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+${TARGET}`, 'i'),
  REPLACE: new RegExp(`^REPLACE\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+${TARGET}`, 'i'),
  UPDATE: new RegExp(`^UPDATE\\s+(?:OR\\s+\\w+\\s+)?${TARGET}\\s+SET\\b`, 'i'),
  DELETE: new RegExp(`^DELETE\\s+FROM\\s+${TARGET}(?:\\s|;|$)`, 'i'),
}

/** 去掉注释与字面量后做关键字判定，返回可用于诊断的纯结构文本。 */
function stripped(sql) {
  return String(sql).replace(NOISE, ' ')
}

/** 去掉字符串与注释、保留标识符：写目标解析用。 */
function withoutStrings(sql) {
  return String(sql).replace(STRINGS, ' ')
}

/**
 * 单语句归一：按 SQLite 脚本规则拆分，触发器整条视为一条。
 * 空文本返回空串，由 authorize 给出可读错误。
 */
function singleStatement(sql) {
  const parts = splitSqliteScript(sql)
  if (parts.length > 1) throw new Error('SQLite 不支持一次执行多条语句。')
  return parts[0] ?? ''
}

export function extractExplainSql(sql) {
  const match = String(sql).trim().match(/^EXPLAIN\s+(?:QUERY\s+PLAN\s+)?([\s\S]+)$/i)
  return match ? match[1].trim() : ''
}

/** 去掉标识符引号：`"books"` / `[books]` / `` `books` `` 都归一为 books。 */
function identifierName(value) {
  const text = String(value || '')
  if (text.startsWith('"')) return text.slice(1, -1).replaceAll('""', '"')
  if (text.startsWith('[')) return text.slice(1, -1)
  if (text.startsWith('`')) return text.slice(1, -1).replaceAll('``', '`')
  return text
}

/**
 * 写目标：只解析单表 DML 的显式目标；DDL、ATTACH、触发器体内的写入不在此列，
 * 返回空数组表示「无法确认目标」，由调用方决定是否跳过目标校验。
 */
function writeTargets(structure, schema) {
  const body = structure.trim()
  const start = body.search(DML_HEAD)
  const head = /^(?:INSERT|REPLACE|UPDATE|DELETE)\b/i.test(body) ? body : WITH_START.test(body) && start >= 0 ? body.slice(start) : ''
  if (!head) return []
  const verb = head.match(/^(INSERT|REPLACE|UPDATE|DELETE)\b/i)?.[1]?.toUpperCase()
  const pattern = verb ? DML_TARGETS[verb] : undefined
  const match = pattern ? head.match(pattern) : null
  if (!match) return []
  const qualified = identifierName(match[1])
  const table = match[2] ? identifierName(match[2]) : qualified
  const owner = match[2] ? qualified : schema
  return [{ schema: owner || DEFAULT_SCHEMA, name: table }]
}

/** 从 FROM / JOIN 里取表名；CTE 名不算目标表，读和写都要参与表锁判定。 */
function referencedTables(structure) {
  const ctes = new Set([...structure.matchAll(/(?:\bwith\b|,)\s*([A-Za-z_][\w$]*|"[^"]+"|`[^`]+`|\[[^\]]+\])\s+as\s*\(/gi)]
    .map(match => identifierName(match[1]).toLowerCase()))
  const tables = []
  for (const match of structure.matchAll(/\b(?:from|join)\s+([A-Za-z_][\w$]*|"[^"]+"|`[^`]+`|\[[^\]]+\])(?:\s*\.\s*([A-Za-z_][\w$]*|"[^"]+"|`[^`]+`|\[[^\]]+\]))?/gi)) {
    const name = identifierName(match[2] || match[1])
    if (!name || ctes.has(name.toLowerCase())) continue
    if (!match[2] && /^(?:select|values)$/i.test(name)) continue
    if (!tables.includes(name)) tables.push(name)
  }
  return tables
}

function selectResult(text, structure = '') {
  return { kind: 'select', tables: referencedTables(structure), references: [], aliases: new Set(), sql: text }
}

function writeResult(text, structure, schema) {
  const targets = writeTargets(structure, schema)
  const tables = [...new Set([...targets.map(target => target.name), ...referencedTables(structure)])]
  return { kind: 'write', tables, targets, references: [], aliases: new Set(), sql: text }
}

/** 授权结果与公共 SQL 主链路同形：写语句带上目标表，读语句保持空目标。 */
export async function authorize(sql, schema) {
  const text = singleStatement(sql)
  const structure = stripped(text).trim()
  const skeleton = withoutStrings(text).trim()
  if (!structure) throw new Error('SQLite 需要一条可执行的 SQL 语句。')
  if (PRAGMA_START.test(structure)) {
    // 读 PRAGMA 与 SELECT 一样返回结果集；按 select 授权，公共链路才会走查询通道而不是 MySQL SHOW 通道。
    if (structure.includes('=')) return writeResult(text, skeleton, schema)
    return selectResult(text, skeleton)
  }
  if (/^EXPLAIN\b/i.test(structure)) {
    const inner = extractExplainSql(text)
    const authorized = inner ? await authorize(inner, schema) : undefined
    if (authorized?.kind !== 'select') throw new Error('EXPLAIN 仅支持查询语句。')
    return { ...authorized, kind: 'explain', sql: text, targetSql: inner }
  }
  if (READ_ONLY_START.test(structure) && !WRITE_KEYWORD.test(structure)) return selectResult(text, skeleton)
  // WITH 引导的查询同样只读；带写关键字才按写入处理。
  if (WITH_START.test(structure) && !WRITE_KEYWORD.test(structure)) return selectResult(text, skeleton)
  // 其余一律按写入处理：明确的 DML 带目标表，DDL/事务控制交给执行层判定。
  return writeResult(text, skeleton, schema)
}
