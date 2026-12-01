import { skipRegion } from '../shared/sql-lex.ts'
import { oracleUnitEnd } from './data-sources/oracle/parse-script.mjs'

// Oracle's execute API accepts one SQL statement or one complete PL/SQL unit.
// Only client delimiters are removed; there is no SQL authorization or rewriting.
export async function oracleManualStatements(text) {
  const statements = []
  let start = 0, index = 0, procedural
  const push = end => {
    const sql = text.slice(start, end).trim()
    if (sql && procedural !== undefined) statements.push(sql)
  }
  while (index < text.length) {
    const region = skipRegion(text, index, 'oracle')
    if (region.kind) { index = region.index; continue }
    const slash = procedural !== false && text[index] === '/' && /^[^\S\r\n]*$/.test(text.slice(text.lastIndexOf('\n', index - 1) + 1, index))
      && /^[^\S\r\n]*(?:\r?\n|$)/.test(text.slice(index + 1))
    if (slash) {
      push(index); start = ++index; procedural = undefined
      continue
    }
    if (procedural === undefined && !/\s/.test(text[index])) {
      let prefix = '', cursor = index
      while (cursor < text.length) {
        const token = skipRegion(text, cursor, 'oracle')
        if (token.kind === 'comment') { prefix += ' '; cursor = token.index; continue }
        if (token.kind) break
        prefix += text[cursor++]
        if (text[cursor - 1] === ';') break
      }
      if (/^with\s+(?:function|procedure)\b/i.test(prefix)) {
        const tail = text.slice(index)
        const end = await oracleUnitEnd(tail)
        if (end === undefined) {
          statements.push(text.slice(start).trim().replace(/;$/, ''))
          return statements
        }
        procedural = false
        index += end
        continue
      }
      procedural = /^(?:begin\b|declare\b|create\s+(?:or\s+replace\s+)?(?:(?:non)?editionable\s+)?(?:procedure|function|package|trigger|type)\b)/i.test(prefix)
    }
    if (text[index] === ';' && !procedural) {
      push(index); start = index + 1; procedural = undefined
    }
    index++
  }
  push(text.length)
  return statements
}
