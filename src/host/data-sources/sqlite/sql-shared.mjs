/** SQLite 标识符引号：双引号包裹，内部双引号成对转义；引号内标识符保留原样大小写。 */
export function sqliteQuote(value) {
  return `"${String(value).replaceAll('"', '""')}"`
}

/** 跳过字符串、引号标识符与注释，返回下一个可参与结构判定的下标。 */
function skipLiteral(text, index) {
  const char = text[index]
  if (char === "'" || char === '"' || char === '`') {
    for (let cursor = index + 1; cursor < text.length; cursor += 1) {
      if (text[cursor] !== char) continue
      if (text[cursor + 1] === char) { cursor += 1; continue }
      return cursor + 1
    }
    return text.length
  }
  if (char === '[') {
    const end = text.indexOf(']', index + 1)
    return end < 0 ? text.length : end + 1
  }
  if (char === '-' && text[index + 1] === '-') {
    const end = text.indexOf('\n', index)
    return end < 0 ? text.length : end
  }
  if (char === '/' && text[index + 1] === '*') {
    const end = text.indexOf('*/', index + 2)
    return end < 0 ? text.length : end + 2
  }
  return index
}

function readWord(text, index) {
  let end = index + 1
  while (end < text.length && /[A-Za-z0-9_$]/.test(text[end])) end += 1
  return text.slice(index, end)
}

/**
 * SQLite 脚本拆分：按 `;` 切分，但 `CREATE TRIGGER ... BEGIN ... END` 必须整条下发
 * （触发器体内的 `;` 不是语句边界）。字符串、引号标识符与注释不参与切分。
 */
export function splitSqliteScript(text) {
  const source = String(text ?? '')
  const statements = []
  let start = 0, index = 0, trigger = false, depth = 0
  const push = end => {
    const sql = source.slice(start, end).trim().replace(/;\s*$/, '')
    if (sql) statements.push(sql)
  }
  while (index < source.length) {
    const skipped = skipLiteral(source, index)
    if (skipped > index) { index = skipped; continue }
    if (/[A-Za-z_]/.test(source[index])) {
      const word = readWord(source, index)
      if (!trigger && /^create$/i.test(word)) {
        trigger = /^\s*(?:temp(?:orary)?\s+)?trigger\b/i.test(source.slice(index + word.length))
      } else if (trigger) {
        // BEGIN/CASE 打开块，END 关闭块；块未闭合前的 `;` 属于触发器体。
        if (/^(?:begin|case)$/i.test(word)) depth += 1
        else if (/^end$/i.test(word)) depth = Math.max(0, depth - 1)
      }
      index += word.length
      continue
    }
    if (source[index] === ';' && (!trigger || depth === 0)) {
      push(index)
      start = index + 1
      trigger = false
      depth = 0
    }
    index += 1
  }
  push(source.length)
  return statements
}
