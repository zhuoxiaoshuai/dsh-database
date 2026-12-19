/**
 * 测试组织规范（docs/testing-strategy.md §3）的可执行规则，纯函数、无 IO。
 *
 * 规则编号与文档一致：
 *  R1 test/ 顶层白名单：unit/ contract/ guards/ integration/ support/ fixtures/
 *  R2 测试文件名禁止日期、批次编号（B-xx / F3-03）、repair / review / regressions / fix / fixes / batch 批次词
 *  R3 测试/分组标题禁止 B-xx / Fx-yy / P01 等计划编号 / review fix / 日期
 *  R4 非守卫测试不得读取生产源码/样式/脚本做文本断言
 *  R5 仅 test/support/tsx-harness.mjs（与既有 ob-jdbc-fixture.mjs）可 import esbuild
 *  R6 仅 test/support/with-env.mjs 可修改 process.env
 *  R7 organization-baseline.json 棘轮只减不增
 */

export const ALLOWED_TOP_LEVEL = Object.freeze(['unit', 'contract', 'guards', 'integration', 'support', 'fixtures'])

const DATE = String.raw`\d{4}-\d{2}-\d{2}`
const BATCH_TOKEN = String.raw`(?:${DATE}|b\d+(?:-b\d+)?|f\d+-\d+|repair|review|regressions|fix|fixes|batch)`

const FILENAME_PATTERN = new RegExp(`(?:^|-)${BATCH_TOKEN}(?:-|\\.|$)`, 'i')
const TITLE_PATTERN = new RegExp(String.raw`(?:\bB-?\d+\b|\bF\d+-\d+\b|\bP[0-3]\b|review[- ]fix|${DATE})`, 'i')
const PLAN_NUMBER_PATTERN = /\b(?:P\d{2,}|G\d{2}|A3)\b/

const ESBUILD_ALLOWED = new Set(['test/support/tsx-harness.mjs', 'test/support/ob-jdbc-fixture.mjs'])
const ENV_WRITER_ALLOWED = new Set(['test/support/with-env.mjs'])

export function normalizePath(path) {
  return String(path).replaceAll('\\', '/').replace(/^\.\//, '')
}

/** 去掉注释但保留字符串内容，避免注释里的路径造成误报。 */
export function stripComments(source) {
  let out = ''
  let i = 0
  const n = source.length
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? n : end + 2
      continue
    }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i + 2)
      if (end === -1) break
      out += '\n'
      i = end + 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue }
        if (source[j] === ch) { j++; break }
        j++
      }
      out += source.slice(i, j)
      i = j
      continue
    }
    out += ch
    i++
  }
  return out
}

/**
 * 收集 test/ 顶层条目违规（R1）。
 * @param {string[]} entries test/ 目录下的直接子项名称
 */
export function checkTopLevel(entries) {
  const violations = []
  for (const name of entries) {
    if (!ALLOWED_TOP_LEVEL.includes(name)) {
      violations.push({ rule: 'R1', path: `test/${normalizePath(name)}`, detail: `top-level entry not allowed: ${name}` })
    }
  }
  return violations
}

/**
 * 文件名规则（R2）。输入相对仓库根的路径，只检查 test 目录内的 .test.mjs 文件。
 */
export function checkFileName(relativePath) {
  const path = normalizePath(relativePath)
  if (!path.endsWith('.test.mjs')) return []
  const base = path.split('/').pop()
  const stem = base.slice(0, -'.test.mjs'.length)
  const match = stem.match(FILENAME_PATTERN)
  if (!match) return []
  return [{ rule: 'R2', path, detail: `batch/date token in filename: ${match[0]}` }]
}

/**
 * 从源码中提取 test/it/describe 调用的标题字面量。
 * @returns {{ title: string, line: number }[]}
 */
export function extractTestTitles(source) {
  // 记录源码中字符串字面量覆盖的区间：合成样本里嵌在字符串里的 `test('...')` 不是真实标题。
  const quotedSpans = []
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (ch !== "'" && ch !== '"' && ch !== '`') continue
    const start = i
    i++
    while (i < source.length) {
      if (source[i] === '\\') { i += 2; continue }
      if (source[i] === ch) break
      i++
    }
    quotedSpans.push([start, i])
  }
  const insideQuoted = index => quotedSpans.some(([start, end]) => index > start && index < end)
  const titles = []
  const re = /\b(?:test|it|describe)(?:\.(?:skip|todo|only|each))?\s*\(\s*(['"`])/g
  let match
  while ((match = re.exec(source))) {
    if (insideQuoted(match.index)) {
      re.lastIndex = match.index + 1
      continue
    }
    const quote = match[1]
    const start = re.lastIndex
    let i = start
    let value = ''
    while (i < source.length) {
      const ch = source[i]
      if (ch === '\\') {
        value += source.slice(i, i + 2)
        i += 2
        continue
      }
      if (ch === quote) break
      value += ch
      i++
    }
    if (i < source.length) {
      const line = source.slice(0, match.index).split('\n').length
      titles.push({ title: value, line })
    }
    re.lastIndex = i + 1
  }
  return titles
}

/** 标题规则（R3）。 */
export function checkTitles(relativePath, source) {
  const path = normalizePath(relativePath)
  const violations = []
  for (const { title, line } of extractTestTitles(source)) {
    const match = title.match(TITLE_PATTERN) || title.match(PLAN_NUMBER_PATTERN)
    if (match) {
      violations.push({ rule: 'R3', path, detail: `title line ${line} has batch/date marker "${match[0]}": ${title.slice(0, 80)}` })
    }
  }
  return violations
}

/** 生产源码 / 样式 / 脚本路径字面量。 */
const PRODUCTION_LITERAL = /(?:['"`](?:[^'"`\n]*\/)?(?:src|scripts)\/|['"`][^'"`\n]*(?:style\.css|theme\.css|style-css\.ts))/

function matchingCallArgument(code, openIndex) {
  let depth = 0
  let i = openIndex
  const n = code.length
  while (i < n) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue }
        if (code[j] === ch) { j++; break }
        j++
      }
      i = j
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return code.slice(openIndex + 1, i)
    }
    i++
  }
  return ''
}

function collectReaderNames(code) {
  const names = new Set(['readFileSync', 'readFile', 'createReadStream'])
  const arrow = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*([^\n]+)/g
  let match
  while ((match = arrow.exec(code))) {
    if (/\b(?:readFileSync|readFile|createReadStream)\s*\(/.test(match[2])) names.add(match[1])
  }
  const fn = /function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/g
  while ((match = fn.exec(code))) {
    if (/\b(?:readFileSync|readFile|createReadStream)\s*\(/.test(match[2])) names.add(match[1])
  }
  return names
}

function collectProductionVariables(code) {
  const names = new Set()
  const decl = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^\n;]+)/g
  let match
  while ((match = decl.exec(code))) {
    if (PRODUCTION_LITERAL.test(match[2])) names.add(match[1])
  }
  return names
}

/** 源码文本断言规则（R4）。守卫目录豁免。 */
export function checkSourceTextAssertions(relativePath, source) {
  const path = normalizePath(relativePath)
  if (path.startsWith('test/guards/')) return []
  if (!/\.(?:test\.mjs|test\.mts|test\.js)$/.test(path)) return []
  const code = stripComments(source)
  const readers = collectReaderNames(code)
  const productionVariables = collectProductionVariables(code)
  const readerPattern = new RegExp(String.raw`\b(?:${[...readers].join('|')})\s*\(`, 'g')
  let match
  while ((match = readerPattern.exec(code))) {
    const openIndex = match.index + match[0].length - 1
    const argument = matchingCallArgument(code, openIndex)
    const direct = PRODUCTION_LITERAL.test(argument)
    const indirect = [...productionVariables].some(name => new RegExp(String.raw`\b${name}\b`).test(argument))
    if (direct || indirect) {
      return [{ rule: 'R4', path, detail: 'reads production source/style/script text for assertions' }]
    }
  }
  return []
}

/** esbuild 导入规则（R5）。 */
export function checkEsbuildImport(relativePath, source) {
  const path = normalizePath(relativePath)
  if (ESBUILD_ALLOWED.has(path)) return []
  if (!/\.(?:test\.mjs|test\.mts|test\.js|mjs|ts|tsx)$/.test(path)) return []
  const code = stripComments(source)
  const imports = /(?:from\s*['"]esbuild['"]|import\s*\(\s*['"]esbuild['"]\s*\)|require\s*\(\s*['"]esbuild['"]\s*\))/.test(code)
  if (!imports) return []
  return [{ rule: 'R5', path, detail: 'imports esbuild outside test/support/tsx-harness.mjs' }]
}

/** process.env 写入规则（R6）。 */
export function checkEnvWrite(relativePath, source) {
  const path = normalizePath(relativePath)
  if (ENV_WRITER_ALLOWED.has(path)) return []
  if (!/\.(?:test\.mjs|test\.mts|test\.js|mjs|ts|tsx)$/.test(path)) return []
  const code = stripComments(source)
  const writes = /(?:process\.env\.[A-Za-z_$][\w$]*\s*=(?!=)|process\.env\[[^\]]+\]\s*=(?!=)|delete\s+process\.env(?:\.|\[)|Object\.assign\(\s*process\.env\b)/.test(code)
  if (!writes) return []
  return [{ rule: 'R6', path, detail: 'writes process.env outside test/support/with-env.mjs' }]
}

/**
 * 对一组文件运行全部文件级规则。
 * @param {{ path: string, source?: string }[]} files 已读取源码的文件记录（path 相对仓库根）
 * @param {string[]} [topLevelEntries] test/ 顶层条目
 */
export function collectViolations(files, topLevelEntries = []) {
  const violations = []
  violations.push(...checkTopLevel(topLevelEntries))
  for (const file of files) {
    const path = normalizePath(file.path)
    violations.push(...checkFileName(path))
    if (typeof file.source === 'string') {
      violations.push(...checkTitles(path, file.source))
      violations.push(...checkSourceTextAssertions(path, file.source))
      violations.push(...checkEsbuildImport(path, file.source))
      violations.push(...checkEnvWrite(path, file.source))
    }
  }
  return violations
}

export function violationKey(violation) {
  if (violation.rule === 'R3') {
    const title = violation.detail.split(': ').slice(1).join(': ')
    return `R3:${violation.path}:${title}`
  }
  return `${violation.rule}:${violation.path}`
}

export function violationKeys(violations) {
  return [...new Set(violations.map(violationKey))].sort()
}

/**
 * R7 棘轮比较：任何新增违规或基线中已消失（未同步收缩）的条目都返回差异。
 */
export function compareBaseline(currentKeys, baselineKeys) {
  const current = new Set(currentKeys)
  const baseline = new Set(baselineKeys)
  const added = [...current].filter(key => !baseline.has(key)).sort()
  const resolved = [...baseline].filter(key => !current.has(key)).sort()
  return { added, resolved }
}