import {applyEdits, format as formatJsonWhitespace} from 'jsonc-parser'
import {isMap, isScalar, isSeq, parseAllDocuments} from 'yaml'
import {diagnoseNacosConfigFormat} from './nacos-config-format.mjs'
import {normalizeNacosConfigType} from './nacos-config-types.mjs'

/** 支持安全格式化的类型：只调整空白，不改语义。HTML 空白参与渲染，纯文本无需处理。 */
const FORMATTABLE = new Set(['json', 'yaml', 'properties', 'xml'])
const INDENT = '  '

const toLf = text => text.replace(/\r\n?/g, '\n')
const indentWidth = line => /^ */.exec(line)[0].length
const lineStarts = text => {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  return starts
}
const lineAt = (starts, offset) => {
  let low = 0, high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= offset) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * 收集 YAML 中不能被重排的行：多行标量内容（引号/纯量）原样保留；
 * 块标量（| 与 >）内容随父键平移，值不变。
 */
function yamlProtectedLines(text) {
  const starts = lineStarts(text)
  const protectedLines = new Map()
  const docs = parseAllDocuments(text, {uniqueKeys: true, prettyErrors: false})
  const walk = node => {
    if (!node) return
    const [from, to] = node.range || [0, 0]
    const start = lineAt(starts, from)
    const end = lineAt(starts, Math.max(from, to - 1))
    if (isScalar(node)) {
      if (end > start) {
        const block = node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED'
        for (let line = start + 1; line <= end; line++) protectedLines.set(line, block ? {header: start} : 'keep')
      }
      return
    }
    if (node.flow === true && end > start) {
      for (let line = start + 1; line <= end; line++) if (!protectedLines.has(line)) protectedLines.set(line, 'keep')
    }
    if (isMap(node)) for (const pair of node.items) { walk(pair.key); walk(pair.value) }
    else if (isSeq(node)) for (const item of node.items) walk(item)
  }
  for (const doc of docs) walk(doc.contents)
  return protectedLines
}

/** YAML：按结构深度把缩进归一到 2 空格，清理行尾空白；注释、锚点、键序、块标量内容全部保留。 */
function formatYamlText(content) {
  const text = toLf(content)
  const protectedLines = yamlProtectedLines(text)
  const lines = text.split('\n')
  const depths = new Map()
  const stack = [{width: 0, depth: 0}]
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    if (protectedLines.has(index) || !raw.trim()) continue
    const width = indentWidth(raw)
    if (/^ *#/.test(raw)) {
      let depth = 0
      for (let level = stack.length - 1; level >= 0; level--) if (stack[level].width <= width) { depth = stack[level].depth; break }
      depths.set(index, depth)
      continue
    }
    while (stack.length > 1 && width < stack[stack.length - 1].width) stack.pop()
    const top = stack[stack.length - 1]
    const depth = width > top.width ? top.depth + 1 : top.depth
    if (width > top.width) stack.push({width, depth})
    depths.set(index, depth)
  }
  const shifts = new Map()
  for (const [line, info] of protectedLines) {
    if (info === 'keep') continue
    const depth = depths.get(info.header)
    if (depth === undefined) continue
    const delta = depth * INDENT.length - indentWidth(lines[info.header] || '')
    if (delta !== 0) shifts.set(line, delta)
  }
  return lines.map((raw, index) => {
    const info = protectedLines.get(index)
    if (info === 'keep') return raw
    if (info) {
      const shift = shifts.get(index)
      if (!shift || !raw.trim()) return raw
      const width = indentWidth(raw)
      return ' '.repeat(Math.max(0, width + shift)) + raw.slice(width)
    }
    const line = raw.replace(/[ \t]+$/, '')
    if (!line.trim()) return ''
    const depth = depths.get(index)
    return depth === undefined ? line : INDENT.repeat(depth) + line.slice(indentWidth(line))
  }).join('\n')
}

/** Properties：行首/行尾空白归一，首个未转义分隔符两侧空白归一；注释、转义、续行原样。 */
function formatPropertiesText(content) {
  return toLf(content).split('\n').map(raw => {
    const trailing = /[ \t\f]*$/.exec(raw)[0]
    const line = raw.slice(0, raw.length - trailing.length)
    if (!line.trim()) return ''
    if (/^[ \t\f]*[#!]/.test(line)) return line
    const body = line.replace(/^[ \t\f]+/, '')
    let index = 0
    while (index < body.length) {
      if (body[index] === '\\') { index += 2; continue }
      if (body[index] === '=' || body[index] === ':') break
      index++
    }
    if (index >= body.length) return body + trailing
    const key = body.slice(0, index).replace(/[ \t\f]+$/, '')
    return `${key}${body[index]}${body.slice(index + 1).replace(/^[ \t\f]+/, '')}${trailing}`
  }).join('\n')
}

/** 把 XML 切成标签/文本/注释/CDATA/声明 token；遇到无法闭合的结构返回 null。 */
function tokenizeXml(text) {
  const tokens = []
  let index = 0
  while (index < text.length) {
    const open = text.indexOf('<', index)
    if (open < 0) { tokens.push({kind: 'text', raw: text.slice(index)}); break }
    if (open > index) tokens.push({kind: 'text', raw: text.slice(index, open)})
    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4)
      if (end < 0) return null
      tokens.push({kind: 'comment', raw: text.slice(open, end + 3)})
      index = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open + 9)
      if (end < 0) return null
      tokens.push({kind: 'cdata', raw: text.slice(open, end + 3)})
      index = end + 3
      continue
    }
    if (text.startsWith('<?', open)) {
      const end = text.indexOf('?>', open + 2)
      if (end < 0) return null
      tokens.push({kind: 'pi', raw: text.slice(open, end + 2)})
      index = end + 2
      continue
    }
    let cursor = open + 1
    let quote = ''
    while (cursor < text.length) {
      const char = text[cursor]
      if (quote) { if (char === quote) quote = '' }
      else if (char === '"' || char === "'") quote = char
      else if (char === '>') break
      cursor++
    }
    if (cursor >= text.length) return null
    const raw = text.slice(open, cursor + 1)
    tokens.push({kind: raw.startsWith('<!') ? 'decl' : 'tag', raw})
    index = cursor + 1
  }
  return tokens
}

/**
 * XML：元素之间重排缩进，含实际文本的元素保持单行内联（文本节点原样），只丢弃标签间的纯空白。
 * 无法闭合的结构返回 null。
 */
function formatXmlText(content) {
  const text = toLf(content)
  const tokens = tokenizeXml(text)
  if (!tokens || !tokens.some(token => token.kind === 'tag')) return null
  const lines = []
  const stack = []
  let lastWasOpen = false
  const append = raw => { lines[lines.length - 1] += raw }
  const push = raw => { lines.push(INDENT.repeat(stack.length) + raw) }
  for (const token of tokens) {
    const parentInline = stack.length > 0 && stack[stack.length - 1]
    if (token.kind === 'text') {
      if (!token.raw.trim()) {
        if (parentInline) append(token.raw)
        continue
      }
      if (lastWasOpen) { stack[stack.length - 1] = true; append(token.raw) }
      else if (parentInline) append(token.raw)
      else { push(token.raw); stack[stack.length - 1] = true }
      lastWasOpen = false
      continue
    }
    const closing = token.kind === 'tag' && /^<\//.test(token.raw)
    const selfClosing = token.kind === 'tag' && /\/>$/.test(token.raw)
    if (closing) {
      if (stack.pop()) append(token.raw)
      else push(token.raw)
    } else if (parentInline) append(token.raw)
    else push(token.raw)
    if (token.kind === 'tag' && !closing && !selfClosing) stack.push(false)
    lastWasOpen = token.kind === 'tag' && !closing && !selfClosing
  }
  return `${lines.join('\n')}\n`
}

/** JSON：只做空白重排（不 parse 成对象再序列化），键序、数字字面量、转义原样。 */
function formatJsonText(content) {
  const edits = formatJsonWhitespace(content, undefined, {insertSpaces: true, tabSize: INDENT.length, eol: '\n'})
  return `${applyEdits(content, edits).replace(/[ \t\r\n]+$/, '')}\n`
}

/** @returns {{ok:false,text:null,reason:string,issues:Array<object>}} */
const refuse = (reason, issues = []) => ({ok: false, reason, issues, text: null})
const issueSummary = issue => `${issue.message}（第 ${issue.line} 行第 ${issue.column} 列）`

/**
 * 格式化 Nacos 配置正文。非法内容一律拒绝并返回原文未改的信号，由调用方提示。
 * @param {string} content 配置正文
 * @param {string} type 配置格式
 * @returns {{ok:true,text:string,changed:boolean}|{ok:false,text:null,reason:string,issues:Array<object>}}
 */
export function formatNacosConfigText(content, type) {
  const format = normalizeNacosConfigType(type)
  if (typeof content !== 'string') return refuse('配置正文无效。')
  if (!FORMATTABLE.has(format)) {
    const reason = format === 'html'
      ? 'HTML 的空白参与渲染，未提供自动格式化。'
      : format === 'text' ? '纯文本无需格式化。' : '该配置类型未校验，不支持自动格式化。'
    return refuse(reason)
  }
  const issues = diagnoseNacosConfigFormat(content, format)
  if (issues.length) return refuse(issueSummary(issues[0]), issues)
  let text = null
  try {
    if (format === 'json') text = formatJsonText(content)
    else if (format === 'yaml') text = formatYamlText(content)
    else if (format === 'properties') text = formatPropertiesText(content)
    else text = formatXmlText(content)
  } catch {
    text = null
  }
  if (typeof text !== 'string') return refuse('内容含无法安全格式化的结构，已保留原文。')
  const after = diagnoseNacosConfigFormat(text, format)
  if (after.length) return refuse('格式化结果未通过校验，已保留原文。', after)
  return {ok: true, text, changed: text !== content}
}
