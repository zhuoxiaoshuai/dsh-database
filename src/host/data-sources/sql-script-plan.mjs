import { lexProfileOf, scanRegion, splitStatements } from '../../shared/sql-lex.ts'
import { stripLeadingComments } from '../../shared/sql-text.ts'
import { oracleManualStatements } from '../manual-sql.mjs'
import { splitMysqlManualScript, splitPostgresManualScript } from './manual-script.mjs'
import { splitGoBatches } from './sqlserver/sql-shared.mjs'
import { splitSqliteScript } from './sqlite/sql-shared.mjs'

const MYSQL_FAMILY = new Set(['mysql', 'oceanbase-mysql'])
const ORACLE_FAMILY = new Set(['oracle', 'oceanbase-oracle'])

const DDL_HEAD = /^(?:create|alter|drop|rename|truncate|comment|grant|revoke)\b/i
const READ_HEAD = /^[(\s]*(?:select|show|describe|desc|explain|values|table|pragma|help)\b/i
const WRITE_HEAD = /^(?:insert|update|delete|merge|replace|call|exec|execute|do|copy|load|vacuum|analyze|reindex|attach|detach)\b/i
const PLSQL_HEAD = /^(?:begin\b|declare\b|create\s+(?:or\s+replace\s+)?(?:(?:non)?editionable\s+)?(?:procedure|function|package|trigger|type)\b)/i

const ORACLE_SQLPLUS = /^[ \t]*(?:@|@@|PROMPT|SPOOL|WHENEVER|EXEC|EXECUTE|CONNECT|ACCEPT|DEFINE|UNDEFINE|COLUMN|COL|TTITLE|BTITLE|VARIABLE|VAR|PRINT|SHOW|DESC|DESCRIBE|REM|REMARK|PAUSE|HOST|START|QUIT|EXIT|CLEAR|BREAK|COMPUTE|SAVE|GET|ED|EDIT|LIST|RUN|SET\s+(?:SERVEROUTPUT|SERVEROUT|DEFINE|ECHO|FEEDBACK|TIMING|TIMI|LINESIZE|LIN|PAGESIZE|PAGES|SQLBLANKLINES|SCAN|VERIFY|VER|HEADING|HEA|LONG|NUMWIDTH|NUM|WRAP|TRIMSPOOL|TRIMOUT|AUTOCOMMIT|TERMOUT|COLSEP|NEWPAGE|RECSEP|SPACE|TAB|DML|ARRAYSIZE|ARRAY)\b)/i
const PG_META = /^[ \t]*\\\S*/
const PG_COPY_STDIN = /(?<![\\\w])COPY\b[^;]*?\bFROM\s+STDIN\b/i

function lineAt(text, index) {
  let line = 1
  for (let cursor = 0; cursor < index && cursor < text.length; cursor += 1) if (text.charCodeAt(cursor) === 10) line += 1
  return line
}

/** 把字符串、引号标识符与注释替换为空格（保留换行）：用于在“纯 SQL 骨架”上做指令/关键字扫描。 */
function maskedSql(text, dialect) {
  const profile = lexProfileOf(dialect)
  const chars = [...text]
  let index = 0
  while (index < text.length) {
    const region = scanRegion(text, index, profile)
    if (region.kind) {
      const end = Math.max(region.index, index + 1)
      for (let cursor = index; cursor < end && cursor < chars.length; cursor += 1) {
        if (chars[cursor] !== '\n' && chars[cursor] !== '\r') chars[cursor] = ' '
      }
      index = end
      continue
    }
    index += 1
  }
  return chars.join('')
}

function unclosedIssue(sql, dialect) {
  const profile = lexProfileOf(dialect)
  let index = 0
  while (index < sql.length) {
    const region = scanRegion(sql, index, profile)
    if (region.kind) {
      if (!region.closed) {
        const lineComment = region.kind === 'comment' && (sql.startsWith('--', index) || sql[index] === '#')
        if (!lineComment) {
          const line = lineAt(sql, index)
          const text = sql.slice(index, index + 12).split(/\r?\n/)[0]
          return { code: 'unclosed', line, text, message: `第 ${line} 行的字符串、引号标识符或注释没有闭合。` }
        }
      }
      index = Math.max(region.index, index + 1)
      continue
    }
    index += 1
  }
  return undefined
}

export function classifyScriptUnit(sql) {
  const head = stripLeadingComments(String(sql ?? '')).trim()
  if (!head) return 'other'
  if (READ_HEAD.test(head)) return 'read'
  if (/^with\b/i.test(head)) return /\b(?:insert|update|delete|merge)\b/i.test(head) ? 'write' : 'read'
  if (DDL_HEAD.test(head)) return 'ddl'
  if (WRITE_HEAD.test(head)) return 'write'
  return 'other'
}

/**
 * MySQL 族 `DELIMITER` 规范化：把指令行替换为空行（保持行号不变），把自定义定界符替换为 `;`。
 * 引号/注释内的同名文本不处理；返回改写后的文本与指令条数。
 */
export function normalizeMysqlDelimiters(text) {
  const profile = lexProfileOf('mysql')
  let out = '', index = 0, delimiter = ';', directives = 0, lineStart = true
  while (index < text.length) {
    if (lineStart) {
      const newline = text.indexOf('\n', index)
      const end = newline < 0 ? text.length : newline
      const line = text.slice(index, end)
      const directive = /^[ \t]*DELIMITER[ \t]+(\S+)[ \t]*$/i.exec(line)
      if (directive) {
        delimiter = directive[1]
        directives += 1
        out += newline < 0 ? '' : '\n'
        index = newline < 0 ? text.length : newline + 1
        continue
      }
    }
    const region = scanRegion(text, index, profile)
    if (region.kind) {
      const next = Math.max(region.index, index + 1)
      const chunk = text.slice(index, next)
      out += chunk
      lineStart = chunk.endsWith('\n')
      index = next
      continue
    }
    if (delimiter !== ';' && text.startsWith(delimiter, index)) {
      out += ';'
      index += delimiter.length
      lineStart = false
      continue
    }
    const char = text[index]
    out += char
    lineStart = char === '\n'
    index += 1
  }
  return { sql: out, directives }
}

function toUnits(statements, source) {
  const units = []
  let cursor = 0
  for (const statement of statements) {
    const found = source.indexOf(statement, cursor)
    const position = found < 0 ? cursor : found
    units.push({ index: units.length, line: lineAt(source, position), sql: statement, kind: classifyScriptUnit(statement) })
    if (found >= 0) cursor = found + statement.length
  }
  return units
}

function countKinds(units) {
  const counts = { units: units.length, read: 0, write: 0, ddl: 0 }
  for (const unit of units) if (unit.kind === 'read' || unit.kind === 'write' || unit.kind === 'ddl') counts[unit.kind] += 1
  return counts
}

function planMysql(dialect, source) {
  const normalized = normalizeMysqlDelimiters(source)
  const split = splitMysqlManualScript(normalized.sql, dialect)
  const units = toUnits(split.statements, normalized.sql)
  const warnings = split.fallback ? ['脚本包含存储过程、触发器或复合语句，整段交由数据库驱动执行。'] : []
  return {
    sql: normalized.sql, units, fallback: split.fallback === true, warnings, issues: [], directives: normalized.directives, plsql: 0,
  }
}

async function planOracle(source) {
  const masked = maskedSql(source, 'oracle')
  const issues = []
  const lines = masked.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const directive = ORACLE_SQLPLUS.exec(line)
    if (directive) {
      const token = /^[ \t]*(\S+)/.exec(line)?.[1] ?? directive[0].trim()
      issues.push({ code: 'sqlplus', line: index + 1, text: token, message: `第 ${index + 1} 行 SQL*Plus 指令 ${token} 无法在插件内执行，请移除后重试。` })
    }
    const substitution = /&&?[A-Za-z_][\w$#]*/.exec(line)
    if (substitution) {
      issues.push({ code: 'substitution', line: index + 1, text: substitution[0], message: `第 ${index + 1} 行使用替换变量 ${substitution[0]}，插件内无法交互输入，请改为字面量后重试。` })
    }
  }
  const statements = await oracleManualStatements(source)
  const units = toUnits(statements, source)
  const plsql = units.filter(unit => PLSQL_HEAD.test(stripLeadingComments(unit.sql).trim())).length
  return { sql: source, units, fallback: false, warnings: [], issues, directives: 0, plsql }
}

function planPostgres(source) {
  const masked = maskedSql(source, 'postgresql')
  const issues = []
  const lines = masked.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const meta = PG_META.exec(lines[index])
    if (meta) issues.push({ code: 'meta', line: index + 1, text: meta[0].trim(), message: `第 ${index + 1} 行 psql 元命令 ${meta[0].trim()} 无法在插件内执行，请移除后重试。` })
  }
  const copy = PG_COPY_STDIN.exec(masked)
  if (copy) {
    const line = lineAt(masked, copy.index)
    issues.push({ code: 'copy-stdin', line, text: 'COPY … FROM STDIN', message: `第 ${line} 行 COPY … FROM STDIN 是客户端数据流，插件内无法执行，请改用 INSERT 或 COPY FROM 服务端文件。` })
  }
  issues.sort((a, b) => a.line - b.line)
  const split = splitPostgresManualScript(source)
  const units = toUnits(split.statements, source)
  const warnings = split.fallback && !copy ? ['包含 SQL 标准复合体，整段交由数据库驱动执行。'] : []
  return { sql: source, units, fallback: split.fallback === true, warnings, issues, directives: 0, plsql: 0 }
}

function planSqlServer(source) {
  const batches = splitGoBatches(source)
  const units = toUnits(batches, source)
  return { sql: source, units, fallback: false, warnings: [], issues: [], directives: 0, plsql: 0 }
}

function planSqlite(source) {
  const statements = splitSqliteScript(source)
  const units = toUnits(statements, source)
  return { sql: source, units, fallback: false, warnings: [], issues: [], directives: 0, plsql: 0 }
}

function leadOf(dialect, counts, issues, extra) {
  if (issues.length) {
    const first = issues[0]
    return first.line > 0 ? `预检未通过 · 第 ${first.line} 行 ${first.text}` : `预检未通过 · ${first.text}`
  }
  if (dialect === 'mysql') return extra.directives > 0 ? `预检完成 · ${extra.directives} 处 DELIMITER 已规范化` : `预检完成 · ${counts.units} 个执行单元`
  if (dialect === 'oceanbase-mysql') return '预检完成 · 按 MySQL 规则拆分'
  if (dialect === 'oracle') return extra.plsql > 0 ? `预检完成 · ${extra.plsql} 个 PL/SQL 块` : `预检完成 · ${counts.units} 个执行单元`
  if (dialect === 'oceanbase-oracle') return '预检完成 · 按 Oracle 规则拆分'
  if (dialect === 'sqlserver') return `预检完成 · ${counts.units} 个 GO 批次`
  if (dialect === 'sqlite') return '预检完成 · 目标 main（固定）'
  return `预检完成 · ${counts.units} 个执行单元`
}

/**
 * 运行 SQL 文件预检（纯函数，不连库）。
 * 输入原文，返回规范化文本、执行单元清单、阻断项与底栏文案。
 */
export async function planSqlScript(dialect, input = {}) {
  const source = String(input?.sql ?? '')
  const sql = source.replace(/^\uFEFF/, '')
  const familyDialect = MYSQL_FAMILY.has(dialect) || ORACLE_FAMILY.has(dialect) || ['postgresql', 'sqlserver', 'sqlite'].includes(dialect) ? dialect : undefined
  if (!familyDialect) throw new Error('此数据源不支持 SQL 脚本。')
  if (!sql.trim()) throw new Error('SQL 文件内容为空。')
  let planned
  if (MYSQL_FAMILY.has(dialect)) planned = planMysql(dialect, sql)
  else if (ORACLE_FAMILY.has(dialect)) planned = await planOracle(sql)
  else if (dialect === 'postgresql') planned = planPostgres(sql)
  else if (dialect === 'sqlserver') planned = planSqlServer(sql)
  else planned = planSqlite(sql)
  const issues = [...planned.issues]
  const unclosed = unclosedIssue(sql, dialect)
  if (unclosed) issues.push(unclosed)
  const counts = countKinds(planned.units)
  if (input?.readOnly === true && counts.write + counts.ddl > 0) {
    issues.push({ code: 'readonly', line: 0, text: '只读连接', message: '只读连接不能执行写入与 DDL。' })
  }
  const issueOrder = issue => issue.line > 0 ? issue.line : Number.MAX_SAFE_INTEGER
  issues.sort((a, b) => issueOrder(a) - issueOrder(b))
  return {
    dialect,
    sql: planned.sql,
    units: planned.units,
    counts,
    issues,
    warnings: planned.warnings,
    lead: leadOf(dialect, counts, issues, { directives: planned.directives, plsql: planned.plsql }),
    fallback: planned.fallback,
    transaction: ORACLE_FAMILY.has(dialect) ? 'whole' : 'unit',
  }
}