/**
 * 数据执行的最小判据：只做“行数”和“首行某列等于某值”，不做表达式引擎。
 *
 * 结论规则与接口工作台一致：没有判据、判据无法评估（脱敏/省略/结构不可比较）返回 unknown；
 * 确实没有返回行、缺列、值不等返回 fail。判据随执行记录落盘，事后可按 taskId 回看。
 */
export type ExpectVerdict = 'pass' | 'fail' | 'unknown'

export type ExpectCheck = {
  name: string
  expected: unknown
  actual: unknown
  /** null 表示无法评估（脱敏、已省略、结构不可比较）；没有返回行/缺列是 fail。 */
  pass: boolean | null
  reason?: string
}

const MAX_CHECKS = 32
const ACTUAL_LIMIT = 600
// 与 ai-redaction.ts 的敏感列规则保持一致，避免 expected 绕过 actual 已有的脱敏。
const SENSITIVE_COLUMN = /(?:^|[^a-z0-9])(?:password|passwd|pwd|token|secret|api[ _-]?key|credential|authorization|cookie|session[ _-]?key|private[ _-]?key)(?:$|[^a-z0-9])/i

/** 执行前先校验形状：判据写错是参数问题，不能等 SQL 跑完才报。 */
export function assertDataExpectShape(expect: unknown): void {
  if (expect === undefined || expect === null) return
  if (typeof expect !== 'object' || Array.isArray(expect)) {
    throw new Error('expect 必须是对象，如 {"rowCount":1,"firstRow":{"id":123}}。')
  }
}

export function evaluateDataExpect(
  spec: unknown,
  data: { columns?: unknown; rows?: unknown; rowCount?: unknown },
): { verdict: ExpectVerdict; checks: ExpectCheck[] } {
  if (spec === undefined || spec === null) return { verdict: 'unknown', checks: [] }
  if (typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('expect 必须是对象，如 {"rowCount":1,"firstRow":{"id":123}}。')
  }

  const checks: ExpectCheck[] = []
  let dropped = 0
  // 最后一条名额留给“判据过多”的提示，避免被截断的判据把整体 verdict 伪装成 pass。
  const add = (check: ExpectCheck) => {
    if (checks.length < MAX_CHECKS - 1) checks.push(check)
    else dropped++
  }

  for (const [key, raw] of Object.entries(spec as Record<string, unknown>)) {
    if (key === 'rowCount') {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
        add({ name: 'rowCount', expected: brief(raw), actual: null, pass: null, reason: 'rowCount 判据必须是非负整数' })
        continue
      }
      const actual = typeof data.rowCount === 'number'
        ? data.rowCount
        : Array.isArray(data.rows) ? data.rows.length : undefined
      if (actual === undefined) {
        add({ name: 'rowCount', expected: raw, actual: null, pass: null, reason: '回执没有行数' })
        continue
      }
      add({ name: 'rowCount', expected: raw, actual, pass: actual === raw })
      continue
    }
    if (key === 'firstRow') {
      if (!isPlainObject(raw)) {
        add({ name: 'firstRow', expected: brief(raw), actual: null, pass: null, reason: 'firstRow 判据必须是 {列: 期望值} 对象' })
        continue
      }
      addFirstRowChecks(raw, data, add)
      continue
    }
    if (key === 'status' || key === 'json' || key === 'exitCode') {
      add({ name: key, expected: brief(raw), actual: null, pass: null, reason: '数据执行不支持该判据' })
      continue
    }
    add({ name: key, expected: brief(raw), actual: null, pass: null, reason: '不支持的判据' })
  }

  if (dropped > 0) {
    checks.push({
      name: 'expect.truncated',
      expected: null,
      actual: null,
      pass: null,
      reason: `判据过多，未评估 ${dropped} 条`,
    })
  }
  return { verdict: verdictOf(checks), checks }
}

/**
 * 失败/取消的执行没有可信结果：不评估判据，直接给 unknown。
 * 成功或未带状态时才进入真正的判据评估。
 */
export function evaluateExecutionExpect(
  status: string | undefined,
  spec: unknown,
  data: { columns?: unknown; rows?: unknown; rowCount?: unknown },
): { verdict: ExpectVerdict; checks: ExpectCheck[] } {
  if (status !== undefined && status !== 'succeeded') return { verdict: 'unknown', checks: [] }
  return evaluateDataExpect(spec, data)
}

function addFirstRowChecks(
  spec: Record<string, unknown>,
  data: { columns?: unknown; rows?: unknown },
  add: (check: ExpectCheck) => void,
): void {
  if (!Array.isArray(data.rows)) {
    for (const [column, expected] of Object.entries(spec)) {
      add({ name: `firstRow.${column}`, expected: brief(expected, column), actual: null, pass: null, reason: '回执没有行数据' })
    }
    return
  }
  if (data.rows.length === 0) {
    for (const [column, expected] of Object.entries(spec)) {
      add({ name: `firstRow.${column}`, expected: brief(expected, column), actual: null, pass: false, reason: '没有返回行' })
    }
    return
  }
  const columns = Array.isArray(data.columns) ? data.columns : []
  const row = data.rows[0]
  if (!Array.isArray(row)) {
    for (const [column, expected] of Object.entries(spec)) {
      add({ name: `firstRow.${column}`, expected: brief(expected, column), actual: null, pass: null, reason: '首行不是单元格数组' })
    }
    return
  }
  for (const [column, expected] of Object.entries(spec)) {
    const index = columnIndex(columns, column)
    if (index < 0) {
      add({ name: `firstRow.${column}`, expected: brief(expected, column), actual: null, pass: false, reason: '没有这一列' })
      continue
    }
    const cell = row[index]
    const available = availableCell(cell)
    if (!available.ok) {
      add({ name: `firstRow.${column}`, expected: brief(expected, column), actual: null, pass: null, reason: available.reason })
      continue
    }
    add({
      name: `firstRow.${column}`,
      expected: brief(expected, column),
      actual: brief(available.value, column),
      pass: scalarEqual(expected, available.value),
    })
  }
}

function availableCell(cell: unknown): { ok: true; value: unknown } | { ok: false; reason: string } {
  // omit 脱敏列在结果里是 undefined：这是“看不到”，不是“值不相等”。
  if (cell === undefined) return { ok: false, reason: '该列未返回（已省略）' }
  if (cell && typeof cell === 'object') {
    if ((cell as { masked?: unknown }).masked === true) return { ok: false, reason: '该列已脱敏，无法判定' }
    return { ok: false, reason: '该单元格不可直接比较' }
  }
  return { ok: true, value: cell }
}

function columnIndex(columns: unknown[], column: string): number {
  const exact = columns.findIndex(item => item === column)
  if (exact >= 0) return exact
  const lowered = column.toLowerCase()
  return columns.findIndex(item => typeof item === 'string' && item.toLowerCase() === lowered)
}

function scalarEqual(expected: unknown, actual: unknown): boolean {
  if (expected === null) return actual === null
  if (actual === null || actual === undefined) return false
  if (typeof expected === 'number') {
    if (typeof actual === 'number') return actual === expected
    const text = String(actual).trim()
    // 只接受十进制文本：Number('0x10') / Number('1e3') 会把非等值文本误判为相等。
    if (Number.isSafeInteger(expected)) {
      // 允许 "1" / "1.00" / "-3.0"；拒绝 0x10、1e3 和带非零小数的文本。
      if (!/^-?\d+(?:\.0+)?$/.test(text)) return false
      try { return BigInt(text.split('.')[0]) === BigInt(expected) } catch { return false }
    }
    return /^-?\d+(?:\.\d+)?$/.test(text) && Number(text) === expected
  }
  if (typeof expected === 'boolean') return String(actual) === String(expected)
  if (typeof expected === 'string') return String(actual) === expected
  return false
}

function verdictOf(checks: ExpectCheck[]): ExpectVerdict {
  if (checks.some(check => check.pass === false)) return 'fail'
  if (checks.some(check => check.pass === null)) return 'unknown'
  return checks.length > 0 ? 'pass' : 'unknown'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function brief(value: unknown, field?: string): unknown {
  if (value === undefined) return null
  // 判据里的密钥列不回显明文：checks 会落执行记录，expected 与 actual 同等对待。
  if (field && isSecretColumn(field)) return '***'
  try {
    const text = JSON.stringify(value)
    if (text === undefined) return null
    return text.length > ACTUAL_LIMIT ? `${text.slice(0, ACTUAL_LIMIT)}…` : value
  } catch {
    return '[无法序列化]'
  }
}

function isSecretColumn(name: string): boolean {
  // 与 ai-redaction.ts 一致：先拆驼峰，避免 userPassword 这类列名漏判。
  return SENSITIVE_COLUMN.test(name.trim().replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
}
