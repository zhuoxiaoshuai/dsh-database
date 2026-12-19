import { skipRegion } from '../../../shared/sql-lex.ts'

/** SQL Server 标识符：方括号包裹，内部 `]` 写成 `]]`。 */
export const sqlserverQuote = value => '[' + String(value).replaceAll(']', ']]') + ']'

/**
 * 按 GO 行切批；返回值已去空白，空批丢弃。
 * 字符串、注释与方括号标识符里的 GO 不生效。
 */
export function splitGoBatches(sql) {
  const text = String(sql || '')
  const parts = []
  let out = '', index = 0, lineStart = true
  while (index < text.length) {
    const region = skipRegion(text, index, 'sqlserver')
    if (region.kind) {
      const end = Math.max(region.index, index + 1)
      const chunk = text.slice(index, end)
      out += chunk
      lineStart = chunk.endsWith('\n')
      index = end
      continue
    }
    if (lineStart) {
      const newline = text.indexOf('\n', index)
      const end = newline < 0 ? text.length : newline
      const line = text.slice(index, end)
      if (/^\s*GO(?:\s+\d+)?\s*$/i.test(line)) {
        parts.push(out)
        out = ''
        index = newline < 0 ? text.length : newline + 1
        lineStart = true
        continue
      }
    }
    const char = text[index]
    out += char
    index += 1
    lineStart = char === '\n'
  }
  parts.push(out)
  return parts.map(part => part.trim()).filter(Boolean)
}

/**
 * 去掉客户端批分隔符 GO（行首、可选计数）。
 * GO 不是 T-SQL 语句；字符串、注释与方括号标识符里的 GO 不生效。
 */
export function stripGoBatches(sql) {
  const text = String(sql || '')
  let out = '', index = 0, lineStart = true
  while (index < text.length) {
    const region = skipRegion(text, index, 'sqlserver')
    if (region.kind) {
      const end = Math.max(region.index, index + 1)
      const chunk = text.slice(index, end)
      out += chunk
      lineStart = chunk.endsWith('\n')
      index = end
      continue
    }
    if (lineStart) {
      const newline = text.indexOf('\n', index)
      const end = newline < 0 ? text.length : newline
      const line = text.slice(index, end)
      if (/^\s*GO(?:\s+\d+)?\s*$/i.test(line)) {
        if (newline < 0) return out
        out += '\n'
        index = newline + 1
        lineStart = true
        continue
      }
    }
    const char = text[index]
    out += char
    index += 1
    lineStart = char === '\n'
  }
  return out
}
