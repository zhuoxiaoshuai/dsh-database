#!/usr/bin/env node
/**
 * 锚点校验（只读）。
 *
 * 扫 `.trae/documents/ui-verification/` 下全部 .md，抽三类锚点：
 *   ① 设计稿行号：`main-v2` / `narrow-v2` / `spec-v2` 的 L<n>、L<n>-<m>，以及 `M L24` / `N L3` / `S L509` 缩写；
 *   ② final-lines 条目编号：`M12` / `N3` / `S17` / `M3–M6`，先解析成（文件, 行区间, 片段）再比对；
 *   ③ 代码文件行号：`style.css:390`、`xxx.tsx:149`、`xxx.mjs:364`（含「文件名 + 空格 + L<n>」写法）。
 *
 * 期望片段取「同一行反引号里的代码片段」，同行取不到则看上一行、下一行（紧邻引用簇）；
 * 条目编号直接用 final-lines 的权威原文；设计锚点若整簇没有反引号片段，再退到紧跟其后的
 * `（…）` 裸片段（`regions/GA-*` 的写法，要求每一段都像代码，散文不认）。
 * 到目标文件的对应行区间做包含匹配：命中 OK；未命中但片段在全文件**唯一命中**记 DRIFT
 * （行号位移，严格模式下阻断）；片段 0 命中或命中多处无法判定记 MISMATCH；
 * 取不到可用片段记 NO-FRAGMENT（严格模式下阻断），目标文件找不到记 FILE-MISSING。
 *
 * 严格闸门口径：所有 live 锚点必须为 OK；MISMATCH、DRIFT、NO-FRAGMENT、FILE-MISSING
 * 均决定 exit 1。DRIFT 仍单独打印实际行号与偏移，NO-FRAGMENT 仍按子类拆解。
 * 归档：`verify-report/anchors-archive.json` 列出的文档整体记 ARCHIVED，明确排除在闸门之外，
 * 但仍打印归档文件数与条目数（不悄悄消失）。
 * `--json` 只输出 JSON；`--all` 让文本模式也打印 OK 明细。
 * `--baseline` 与 `verify-report/anchors-baseline.json` 比对，只允许减少，新增 MISMATCH 即 exit 1；
 * `--baseline=<path>` 可换基线文件。`--update-baseline` 把当前 MISMATCH 冻结为新基线（手动入口）。
 * `--ratchet` 与 `verify-report/anchors-ratchet.json` 比对：四类阻断全部参与、键去行号，只拦新增；
 * `--update-ratchet` 重冻棘轮基线（手动入口）。棘轮是「不新增债务」，不是「锚点全绿」，严格判定仍用默认模式。
 */
import fs from 'node:fs'
import path from 'node:path'
import { anchorsBlockingRows } from './lib/acceptance-gates.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const DOC_ROOT = path.join(ROOT, '.trae/documents/ui-verification')
const DESIGN_DOCS = {
  'main-v2': '.trae/documents/ui-redesign-main-v2.html',
  'narrow-v2': '.trae/documents/ui-redesign-narrow-v2.html',
  'spec-v2': '.trae/documents/ui-redesign-spec-v2.html',
}
/** 代码索引跳过的目录：源码/脚本之外的东西，扫了只会拖慢且不会成为引用目标。 */
const SKIP_DIRS = new Set(['node_modules', '.git', '.trae', 'dist', 'build', 'out', 'coverage', 'release', 'tmp', 'verify-report'])
const CODE_EXT = /\.(?:tsx|ts|mjs|cjs|jsx|js|css|json)$/
const BARE_FILE = /^[\w./\\-]+\.(?:tsx|ts|mjs|cjs|jsx|js|css|json|md|html)$/
const DATE = /^\d{4}[-/]\d{2}[-/]\d{2}$/
/** 片段至少要有一个「像代码」的字符，纯散文/纯数字/纯行号不要。 */
const CODE_CHAR = /[<>{}().=:;#'"[\]]/

const DOC_TOKEN = /(main-v2|narrow-v2|spec-v2)/g
const LINE_TOKEN = /\bL(\d+)(?:\s*[-–—]\s*L?(\d+))?/g
const DESIGN_COLON = /(main-v2|narrow-v2|spec-v2):\s?(\d+)(?:\s*[-–—]\s*L?(\d+))?/g
const CODE_COLON = /([A-Za-z0-9_./\\-]+\.(?:tsx|ts|mjs|cjs|jsx|js|css|json)):L?(\d+)(?:\s*[-–—]\s*L?(\d+))?/g
const CODE_SPACE = /([A-Za-z0-9_./\\-]+\.(?:tsx|ts|mjs|cjs|jsx|js|css|json))[`\s]{1,3}L(\d+)(?:\s*[-–—]\s*L?(\d+))?/g
const BACKTICK = /`([^`\n]+)`/g

/** final-lines 的权威编号表：`M12` → 文件 + 行区间 + 原文片段。 */
const FINAL_LINES = '.trae/documents/ui-verification/stage-c/final-lines.md'
/** 拦截面默认落盘位置；`--baseline=<path>` / `--update-baseline=<path>` 可改。 */
const BASELINE = 'verify-report/anchors-baseline.json'
/** 归档清单：其中的文档整体记 ARCHIVED，不计入 OK/MISMATCH/NO-FRAGMENT。 */
const ARCHIVE = 'verify-report/anchors-archive.json'
/** 文档里 `M L24` / `N L3` / `S L509` 的字母前缀就是这三份稿的缩写。 */
const SHORTHAND_DOC = { M: 'main-v2', N: 'narrow-v2', S: 'spec-v2' }
const ITEM_SINGLE = /(^|[^A-Za-z0-9-])([MNS])(\d{1,2})(?![0-9\-–—])/g
const ITEM_RANGE = /(^|[^A-Za-z0-9-])([MNS])(\d{1,2})\s*[-–—]\s*[MNS](\d{1,2})(?![0-9])/g
/** 括号里「整段都像代码」才算片段；夹了中文注解（`--h-tab:26px 满高`）一律不认。 */
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
function isCodeish(text) {
  if (!text || CJK.test(text)) return false
  if (/^--[\w-]+$/.test(text)) return true
  if (/^[.#]?[A-Za-z_][\w-]*$/.test(text)) return text.length >= 4
  if (/^[A-Za-z-]+:\s*[^\s;]+(?:\s+[^\s;]+)*$/.test(text)) return true
  return /^[.#]?[A-Za-z_][\w-]*\s*\{/.test(text)
}

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/')

function walk(dir, out = []) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out)
    } else {
      out.push(full)
    }
  }
  return out
}

/** 文档树内部文件索引：锚点可以指向验收文档自己的附件（如 stage-c/modules.json）。 */
let viewIndex = null
function buildViewIndex() {
  if (viewIndex) return viewIndex
  viewIndex = new Map()
  for (const file of walk(DOC_ROOT)) {
    const base = path.basename(file)
    const list = viewIndex.get(base) ?? []
    list.push(file)
    viewIndex.set(base, list)
  }
  return viewIndex
}

/** 文件名 → 绝对路径列表，用于解析文档里只写 basename 的代码引用。 */
function buildBaseIndex() {  const index = new Map()
  const files = []
  for (const file of walk(ROOT)) {
    if (!CODE_EXT.test(file)) continue
    files.push(file)
    const list = index.get(path.basename(file)) ?? []
    list.push(file)
    index.set(path.basename(file), list)
  }
  index.files = files
  return index
}

const cache = new Map()
function linesOf(file) {
  if (!cache.has(file)) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      text = ''
    }
    cache.set(file, text.split(/\r?\n/))
  }
  return cache.get(file)
}

/** 反引号里能当期望片段用的内容。 */
function isFragment(text) {
  const value = text.trim()
  if (value.length < 4 || value.length > 200) return false
  if (/^L?\d+(?:\s*[-–—]\s*L?\d+)?$/.test(value)) return false
  if (DATE.test(value)) return false
  if (DESIGN_DOCS[value]) return false
  if (/(?:main-v2|narrow-v2|spec-v2)[\s:：]*L?\d/.test(value)) return false
  if (/\b[\w./-]+\.(?:tsx|ts|mjs|cjs|js|css|json)\s*[:：]?\s*L?\d/.test(value)) return false
  if (/^(?:npm|npx|node|git|powershell)\b/.test(value)) return false
  if (/^(?:verify|params|style|anchors|test|build|lint):/.test(value)) return false
  if (BARE_FILE.test(value)) return false
  if (new RegExp(CODE_COLON.source).test(value)) return false
  // 单个标识符（searchKeymap、useDockSplit）也算片段；要求带大写或下划线，避免把英文单词当代码
  if (/^[A-Za-z_$][\w$]*$/.test(value)) return value.length >= 6 && /[A-Z_]/.test(value)
  return CODE_CHAR.test(value)
}

function fragmentsOn(line) {
  const found = []
  for (const match of line.matchAll(BACKTICK)) {
    if (isFragment(match[1])) found.push({ text: match[1].trim(), at: match.index })
  }
  return found
}

/**
 * 按「紧邻引用簇」取候选片段：同行全部；同行没有就取上一行、其次下一行。
 * 一个格子里常同时出现多个反引号片段（文件、行号、代码、另一个锚点的片段），
 * 因此命中口径是「簇里有一个片段能落到所引区间」即 OK；全落不到才判 MISMATCH。
 */
function clusterFragments(lines, index, isCodeLine) {
  const same = fragmentsOn(lines[index])
  if (same.length) return same
  for (const at of [index - 1, index + 1]) {
    if (at < 0 || at >= lines.length) continue
    if (isCodeLine(at)) continue // 代码围栏里的反引号不是「引用簇」，别拿来当期望片段
    const found = fragmentsOn(lines[at])
    if (found.length) return found
  }
  return []
}

/** 报告「实际位置」时用的主片段：离锚点最近的那个。 */
function nearestFragment(fragments, anchorAt) {
  return fragments.reduce((best, item) => (Math.abs(item.at - anchorAt) < Math.abs(best.at - anchorAt) ? item : best))
}

/** 行内 `file:///…#L385` 链接：多链接行必须按链接顺序配对片段，按字符距离就近会配错（F.md:173 曾把相邻两条互换）。 */
const FILE_LINK = /file:\/\/\/[^\s)]*#L(\d+)(?:\s*[-–—]\s*L?(\d+))?/g

/**
 * 把同一行的长链接和它后面紧跟的反引号片段配成对。
 * 片段取「链接闭合括号之后的第一个反引号片段」；取不到就留 null（明确报配对不确定，不硬配）。
 */
function linkPairs(line) {
  if (!line.includes('file:///')) return []
  const fragments = fragmentsOn(line)
  const pairs = []
  for (const match of line.matchAll(FILE_LINK)) {
    const target = match[0].split('#')[0]
    const name = target.split('/').pop()
    const close = line.indexOf(')', match.index + match[0].length)
    const limit = close < 0 ? match.index + match[0].length : close
    pairs.push({
      name,
      start: Number(match[1]),
      end: Number(match[2] ?? match[1]),
      fragment: fragments.find(item => item.at > limit) ?? null,
    })
  }
  return pairs
}

/**
 * 「原记 L662」「实为 L718-742」这类勘误说明里的行号是历史值，不是当前锚点，不能当引用去校。
 */
function isSuperseded(line, at) {
  return /(原记|旧记|原引|原为|实为|作废|已删|勘误)/.test(line.slice(Math.max(0, at - 6), at))
}

/** 抽设计稿锚点：行号绑到同一行里它前面最近的设计稿标识；`M L24` 这类缩写按字母定稿名。 */
function shorthandOwner(line, at) {
  const before = line.slice(Math.max(0, at - 4), at)
  const match = /(?:^|[^A-Za-z0-9-])([MNS])\s*$/.exec(before)
  return match ? SHORTHAND_DOC[match[1]] : null
}

/** 行号紧跟在代码文件名之后（`style.css L560`、`` `style.css` L560 ``）时归代码锚点，不要再按设计稿解释。 */
function partOfCodeRef(line, at) {
  // `m07-01.css:L4` / `style.css L560` 里的行号是代码锚点的一部分，不能再按设计稿解释。
  // 冒号形态（file.css:L4）此前漏判，会让同一行里的设计稿标识「认领」这个行号，造出假锚点。
  return /[\w./\\-]+\.(?:tsx|ts|mjs|cjs|jsx|js|css|json)(?::L?)?[`\s]{0,2}$/.test(line.slice(Math.max(0, at - 80), at))
}

function designAnchorsOf(line, lineNo) {
  const docs = [...line.matchAll(DOC_TOKEN)].map(match => ({ id: match[1], at: match.index }))
  const tokens = []
  for (const match of line.matchAll(LINE_TOKEN)) {
    tokens.push({ at: match.index, endAt: match.index + match[0].length, single: match[1], range: match[2] })
  }
  for (const match of line.matchAll(DESIGN_COLON)) {
    tokens.push({ at: match.index, endAt: match.index + match[0].length, single: match[2], range: match[3], colonDoc: match[1] })
  }
  const seen = new Set()
  const anchors = []
  for (const token of tokens.sort((left, right) => left.at - right.at)) {
    if (isSuperseded(line, token.at) || partOfCodeRef(line, token.at)) continue
    const nearest = docs.length ? [...docs].reverse().find(doc => doc.at <= token.at)?.id : null
    const owner = token.colonDoc ?? shorthandOwner(line, token.at) ?? nearest
    if (!owner) continue
    const start = Number(token.single)
    const end = token.range ? Number(token.range) : start
    const key = `${owner}:${start}:${end}`
    if (seen.has(key) || start < 1 || end < start) continue
    seen.add(key)
    anchors.push({ kind: 'design', docLine: lineNo, at: token.at, endAt: token.endAt, target: `${owner} L${start}${end === start ? '' : `-${end}`}`, file: path.join(ROOT, DESIGN_DOCS[owner]), start, end })
  }
  return anchors
}

/** final-lines 编号表：`M12` / `N3` / `S17` → 文件 + 行区间 + 原文片段。 */
function loadFinalLines() {
  const registry = new Map()
  const file = path.join(ROOT, FINAL_LINES)
  if (!fs.existsSync(file)) return registry
  let doc = null
  for (const line of linesOf(file)) {
    const section = /^##\s*\d+\.\s*(main-v2|narrow-v2|spec-v2)/.exec(line)
    if (section) {
      doc = section[1]
      continue
    }
    if (/^##\s/.test(line)) {
      doc = null
      continue
    }
    if (!doc || !line.startsWith('|')) continue
    const cells = line.split('|').map(cell => cell.trim())
    if (!/^[MNS]\d{1,2}$/.test(cells[1] ?? '')) continue
    // 第 1/2 节是 5 列（多一个「选择器」列），第 3 节是 4 列；行号区间与片段都在表尾。
    const range = /^(\d+)(?:\s*[-–—]\s*(\d+))?/.exec(cells[cells.length - 3] ?? '')
    const fragment = (cells[cells.length - 2] ?? '').replace(/^`+|`+$/g, '').trim()
    if (!range || !fragment) continue
    registry.set(cells[1], { doc, file: path.join(ROOT, DESIGN_DOCS[doc]), start: Number(range[1]), end: Number(range[2] ?? range[1]), fragment })
  }
  return registry
}

/** 只有「像在引设计条目」才认 `M12`：避免把 `R-M37`、`S2–S6` 场景名、`M04-V1` 误当条目。 */
function looksLikeItemRef(line, start, end) {
  if (/(?:main-v2|narrow-v2|spec-v2|final-lines)/.test(line)) return true
  if (/(?:^|[^A-Za-z])(?:main|narrow|spec)\s*$/.test(line.slice(Math.max(0, start - 8), start))) return true
  return /^\s*[（(]\s*\d/.test(line.slice(end))
}

/** 把 `M12` / `M3–M6` 解析成 final-lines 的（文件, 行区间, 片段），片段以权威表为准。 */
function itemAnchorsOf(line, lineNo, registry) {
  const found = []
  const seen = new Set()
  const push = (id, at, endAt) => {
    const entry = registry.get(id)
    if (!entry || seen.has(id)) return
    seen.add(id)
    const span = entry.start === entry.end ? `${entry.start}` : `${entry.start}-${entry.end}`
    found.push({ kind: 'item', docLine: lineNo, at, endAt, target: `${id}（${entry.doc} ${span}）`, file: entry.file, start: entry.start, end: entry.end, fragment: entry.fragment })
  }
  for (const match of line.matchAll(ITEM_RANGE)) {
    const from = Number(match[3])
    const to = Number(match[4])
    if (to < from || to - from > 12) continue
    if (!looksLikeItemRef(line, match.index, match.index + match[0].length)) continue
    for (let index = from; index <= to; index += 1) push(`${match[2]}${index}`, match.index, match.index + match[0].length)
  }
  for (const match of line.matchAll(ITEM_SINGLE)) {
    if (!looksLikeItemRef(line, match.index, match.index + match[0].length)) continue
    push(`${match[2]}${match[3]}`, match.index, match.index + match[0].length)
  }
  return found
}

function codeAnchorsOf(line, lineNo, baseIndex) {
  const found = []
  const seen = new Set()
  const push = (raw, single, range, at) => {
    const start = Number(single)
    const end = range ? Number(range) : start
    const key = `${raw}:${start}:${end}`
    if (seen.has(key) || start < 1 || end < start) return
    seen.add(key)
    const resolved = resolveCode(raw, baseIndex)
    found.push({ kind: 'code', docLine: lineNo, at, target: `${raw}:${start}${end === start ? '' : `-${end}`}`, ref: raw, start, end, ...resolved })
  }
  for (const match of line.matchAll(CODE_COLON)) push(match[1], match[2], match[3], match.index)
  for (const match of line.matchAll(CODE_SPACE)) push(match[1], match[2], match[3], match.index)
  return found.filter(anchor => !isSuperseded(line, anchor.at))
}

function resolveCode(raw, baseIndex) {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (cleaned.includes('/')) {
    const full = path.join(ROOT, cleaned)
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return { file: full }
    // 文档里写的是相对某层目录的短路径（如 `kafka/overview.tsx`），按后缀匹配一次
    const suffix = (baseIndex.files ?? []).filter(file => `/${rel(file)}`.endsWith(`/${cleaned}`))
    if (suffix.length === 1) return { file: suffix[0] }
  }
  const hits = baseIndex.get(path.basename(cleaned)) ?? []
  if (hits.length === 1) return { file: hits[0] }
  if (hits.length === 0) {
    // 文档树内部引用（如 `modules.json`）：代码索引跳过 .trae，但它是验收文档自己的附件。
    const viewRelative = path.join(DOC_ROOT, cleaned)
    if (fs.existsSync(viewRelative) && fs.statSync(viewRelative).isFile()) return { file: viewRelative }
    const viewHits = buildViewIndex().get(path.basename(cleaned)) ?? []
    if (viewHits.length === 1) return { file: viewHits[0] }
    return { missing: '文件不存在' }
  }
  // 同名多份时按「层级最浅」消歧（文档写 editor.tsx 时指的是 src/client/editor.tsx，不是 src/client/kafka/editor.tsx）；
  // 层级并列仍算未消歧，不猜。
  const depth = (file) => rel(file).split('/').length
  const shallowest = Math.min(...hits.map(depth))
  const near = hits.filter(file => depth(file) === shallowest)
  if (near.length === 1) return { file: near[0] }
  return { missing: `同名文件 ${hits.length} 个，未消歧（${hits.slice(0, 3).map(rel).join(' / ')}${hits.length > 3 ? ' …' : ''}）` }
}

/** 空白不参与比较：源码里 `{` 后常换行、文档里常写一行。只抹空白，不改字面。 */
const tight = (text) => text.replace(/\s+/g, '')

/**
 * 设计稿行号若落在 DOM 上，文档里写的是 CSS 选择器（`.picker`），HTML 里是 `class="picker"`。
 * 这是同一条事实的两种写法，做一次等价翻译，不改变「必须指到同一处」的要求。
 */
function selectorHit(text, fragment) {
  const match = /^([.#])([A-Za-z][\w-]*)$/.exec(fragment.trim())
  if (!match) return false
  const name = match[2]
  const pattern = match[1] === '.' ? new RegExp(`class="[^"]*\\b${name}\\b`) : new RegExp(`id="${name}"`)
  return pattern.test(text)
}

/**
 * 包含匹配。四档都算命中，但记在 mode 里便于复核：
 *   exact    —— 原文逐字包含；
 *   elided   —— 片段里有 `…` / `...` 省略号，按段依次包含（文档常用 `{…}` 省略中间属性）；
 *   ws       —— 只差空白；
 *   selector —— 片段是纯选择器，按 `class="…"` / `id="…"` 等价命中 DOM。
 */
function matchInRange(file, start, end, fragment) {
  const text = linesOf(file).slice(start - 1, end).join('\n')
  if (text.includes(fragment)) return 'exact'
  const body = tight(text)
  const parts = fragment.split(/…|\.\.\./).map(part => part.trim()).filter(Boolean)
  if (/…|\.\.\./.test(fragment) && parts.length) {
    let cursor = 0
    const ordered = parts.every(part => {
      const at = body.indexOf(tight(part), cursor)
      if (at < 0) return false
      cursor = at + tight(part).length
      return true
    })
    if (ordered) return 'elided'
  }
  if (body.includes(tight(fragment))) return 'ws'
  return selectorHit(text, fragment) ? 'selector' : null
}

/** 从 `from` 处的括号起，取配对的括号内容（支持混用全角/半角）。 */
function balanced(line, from) {
  const pairs = { '（': '）', '(': ')' }
  const stack = []
  for (let at = from; at < line.length; at += 1) {
    const char = line[at]
    if (pairs[char]) stack.push(pairs[char])
    else if (stack.length && char === stack[stack.length - 1]) {
      stack.pop()
      if (!stack.length) return line.slice(from + 1, at)
    }
  }
  return null
}

/**
 * regions/GA-* 的写法是「行号（期望片段）」，片段不在反引号里而是裸写在括号中，
 * 例如 `main-v2#L125（--row-tree / height:20px）`。只认「每一块都像代码」的括号内容，
 * 遇到 `（外宽 240 / 206）` 这种散文就返回 null，继续记 NO-FRAGMENT，不猜。
 */
function parenPartsOf(line, anchor) {
  const from = anchor.endAt ?? anchor.at
  if (line[from] !== '（' && line[from] !== '(') return null
  const content = balanced(line, from)
  if (!content) return null
  const parts = []
  for (const chunk of content.split(/\s*\/\s*/).map(text => text.trim()).filter(Boolean)) {
    if (isCodeish(chunk)) {
      parts.push(chunk)
      continue
    }
    const tokens = chunk.split(/\s+/).filter(Boolean)
    if (tokens.length > 1 && tokens.every(text => isCodeish(text))) {
      parts.push(...tokens)
      continue
    }
    return null
  }
  return parts.length ? parts : null
}

/**
 * NO-FRAGMENT 的子类：只做归类，不参与匹配、不影响四状态与退出码。
 *   SHARED-PARENTHESIS —— 一段括号被同一行多个行号引用共用，按位置分配属于语义猜测，不做；
 *   PROSE              —— 括号里是中文散文注解，剥不出代码片段；
 *   UNBOUND            —— 没有可用括号（或括号与锚点不相邻）；
 *   CODE-NO-FRAGMENT   —— 代码文件锚点，同行没有反引号片段；
 *   PAIRING-UNCERTAIN  —— 多长链接行按链接顺序配对后，该链接后面没有片段（不按字符距离硬配）。
 */
const NO_FRAGMENT_KIND = { SHARED: 'SHARED-PARENTHESIS', PROSE: 'PROSE', UNBOUND: 'UNBOUND', CODE: 'CODE-NO-FRAGMENT', PAIRING: 'PAIRING-UNCERTAIN' }
const PAREN_OPEN = { '（': '）', '(': ')' }

/** 行内全部配对括号区间（全角/半角混用按栈配对），用于判定「共用括号」。 */
function parenRegions(line) {
  const regions = []
  const stack = []
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]
    if (PAREN_OPEN[char]) stack.push({ open: char, at })
    else if (stack.length && char === PAREN_OPEN[stack[stack.length - 1].open]) {
      const { at: start } = stack.pop()
      regions.push({ start, end: at, content: line.slice(start + 1, at) })
    }
  }
  return regions
}

/** 锚点对应的括号：优先「完整包住锚点」的最内层，其次「紧跟在锚点后」的那一段。 */
function regionOf(line, anchor, regions) {
  const inner = regions.filter(region => region.start < anchor.at && anchor.endAt <= region.end).sort((left, right) => right.start - left.start)[0]
  if (inner) return inner
  let at = anchor.endAt
  while (line[at] === ' ' || line[at] === '`' || line[at] === '*') at += 1
  return regions.find(region => region.start === at) ?? null
}

/** 只归类不猜：同一括号内锚点数 ≥2 记共用，括号是中文散文记 PROSE，其余记 UNBOUND。 */
function classifyNoFragment(line, anchor, raw, regions) {
  const region = regionOf(line, anchor, regions)
  if (!region) return NO_FRAGMENT_KIND.UNBOUND
  const inside = raw.filter(other => other.at >= region.start && other.endAt <= region.end)
  if (inside.length >= 2) return NO_FRAGMENT_KIND.SHARED
  const chunks = region.content.split(/\s*[/／；;]\s*/).map(text => text.trim()).filter(Boolean)
  return CJK.test(region.content) || !chunks.some(isCodeish) ? NO_FRAGMENT_KIND.PROSE : NO_FRAGMENT_KIND.UNBOUND
}

/** 片段候选的统一入口：反引号片段走原文匹配，括号片段走「所有分段都必须出现」。 */
function matchCandidate(file, start, end, candidate) {
  if (!candidate.parts) return matchInRange(file, start, end, candidate.text)
  const body = tight(linesOf(file).slice(start - 1, end).join('\n'))
  return candidate.parts.every(part => body.includes(tight(part))) ? 'parts' : null
}

function realLocations(file, fragment) {
  const lines = linesOf(file)
  const exact = []
  const loose = []
  const parts = fragment.split(/…|\.\.\./).map(part => tight(part)).filter(Boolean)
  const wanted = tight(fragment)
  lines.forEach((line, index) => {
    if (line.includes(fragment)) exact.push(index + 1)
    else if (lineTight(line).includes(wanted)) loose.push(index + 1)
    else if (parts.length > 1 && parts.every(part => lineTight(line).includes(part))) loose.push(index + 1)
  })
  const hits = exact.length ? exact : loose
  return { hits, mode: exact.length ? 'exact' : 'ws' }
}

const tightCache = new Map()
function lineTight(line) {
  let value = tightCache.get(line)
  if (value === undefined) {
    value = tight(line)
    tightCache.set(line, value)
  }
  return value
}

function collectDocs() {
  return walk(DOC_ROOT).filter(file => file.endsWith('.md')).sort()
}

/** 标记哪些行处在 ``` 代码围栏内（含围栏本身）。 */
function fenceMask(lines) {
  const mask = new Array(lines.length).fill(false)
  let inside = false
  lines.forEach((line, index) => {
    if (/^\s*```/.test(line)) {
      mask[index] = true
      inside = !inside
      return
    }
    mask[index] = inside
  })
  return mask
}

function analyze(baseIndex, registry) {
  const anchors = []
  const docs = collectDocs()
  for (const doc of docs) {
    const lines = linesOf(doc)
    const codeMask = fenceMask(lines)
    lines.forEach((line, index) => {
      const raw = designAnchorsOf(line, index + 1)
        .concat(itemAnchorsOf(line, index + 1, registry))
        .concat(codeAnchorsOf(line, index + 1, baseIndex))
      if (!raw.length) return
      const cluster = clusterFragments(lines, index, at => codeMask[at])
      const pairs = linkPairs(line)
      const regions = parenRegions(line)
      for (const anchor of raw) {
        const row = { doc: rel(doc), docLine: anchor.docLine, kind: anchor.kind, target: anchor.target, start: anchor.start, end: anchor.end }
        if (anchor.file) row.file = rel(anchor.file)
        if (anchor.missing) {
          row.status = 'FILE-MISSING'
          row.detail = anchor.missing
        } else {
          // 条目锚点的期望片段取 final-lines 的权威原文；设计锚点先看反引号，再退到括号里的裸片段。
          let candidates = anchor.kind === 'item' ? [{ text: anchor.fragment, at: anchor.at }] : cluster
          // 同一行多个 file:/// 长链接时，片段按链接顺序配对（长 URL 会让「就近」配错）。配不到片段就不猜。
          let paired = false
          if (anchor.kind === 'code' && pairs.length >= 2) {
            const name = path.basename(anchor.ref ?? '')
            const matched = pairs.filter(pair => pair.name === name && pair.start === anchor.start)
            if (matched.length === 1) {
              paired = true
              candidates = matched[0].fragment ? [matched[0].fragment] : []
            }
          }
          if (!candidates.length && anchor.kind === 'design') {
            const parts = parenPartsOf(line, anchor)
            if (parts) candidates = [{ text: parts.join(' / '), parts, at: anchor.at }]
          }
          if (!candidates.length) {
            row.status = 'NO-FRAGMENT'
            if (paired) row.sub = NO_FRAGMENT_KIND.PAIRING
            else row.sub = anchor.kind === 'design' ? classifyNoFragment(line, anchor, raw, regions) : NO_FRAGMENT_KIND.CODE
          } else {
            row.fragments = candidates.map(item => item.text)
            const hit = candidates.find(item => matchCandidate(anchor.file, anchor.start, anchor.end, item))
            if (hit) {
              row.status = 'OK'
              row.fragment = hit.text
              row.mode = matchCandidate(anchor.file, anchor.start, anchor.end, hit)
            } else {
              const main = nearestFragment(candidates, anchor.at)
              row.fragment = main.text
              // 括号片段没有单一原文，取最长的分段去反查真实行号。
              const probe = main.parts ? [...main.parts].sort((left, right) => right.length - left.length)[0] : main.text
              const real = realLocations(anchor.file, probe)
              row.real = real.hits.slice(0, 8)
              row.realCount = real.hits.length
              row.mode = real.mode
              if (real.hits.length === 1) {
                // 片段在全文件唯一命中，只是行号位移：记 DRIFT，不算错误。
                row.status = 'DRIFT'
                row.realLine = real.hits[0]
                row.delta = real.hits[0] - anchor.start
                row.detail = `片段唯一命中在第 ${real.hits[0]} 行（偏移 ${row.delta > 0 ? '+' : ''}${row.delta}）`
              } else {
                row.status = 'MISMATCH'
                row.detail = real.hits.length
                  ? `片段命中 ${real.hits.length} 处，无法判定（${real.hits.slice(0, 8).join(', ')}${real.hits.length > 8 ? ' …' : ''} 行）`
                  : '片段在该文件全文 0 命中'
              }
            }
          }
        }
        anchors.push(row)
      }
    })
  }
  return { docs, anchors }
}

function summarize(docs, anchors) {
  const blank = file => ({ file, OK: 0, DRIFT: 0, MISMATCH: 0, 'NO-FRAGMENT': 0, 'FILE-MISSING': 0, ARCHIVED: 0, SHARED: 0, PROSE: 0, UNBOUND: 0, CODE: 0, PAIRING: 0 })
  const perFile = new Map()
  for (const doc of docs) perFile.set(rel(doc), blank(rel(doc)))
  for (const row of anchors) {
    const bucket = perFile.get(row.doc) ?? blank(row.doc)
    bucket[row.status] += 1
    // 归档文档的锚点只记 ARCHIVED，子类不参与统计，避免混进 NO-FRAGMENT 的拆解。
    if (row.status !== 'ARCHIVED') {
      if (row.sub === NO_FRAGMENT_KIND.SHARED) bucket.SHARED += 1
      else if (row.sub === NO_FRAGMENT_KIND.PROSE) bucket.PROSE += 1
      else if (row.sub === NO_FRAGMENT_KIND.UNBOUND) bucket.UNBOUND += 1
      else if (row.sub === NO_FRAGMENT_KIND.CODE) bucket.CODE += 1
      else if (row.sub === NO_FRAGMENT_KIND.PAIRING) bucket.PAIRING += 1
    }
    perFile.set(row.doc, bucket)
  }
  const totals = { OK: 0, DRIFT: 0, MISMATCH: 0, 'NO-FRAGMENT': 0, 'FILE-MISSING': 0, ARCHIVED: 0 }
  for (const row of anchors) totals[row.status] += 1
  const live = anchors.filter(row => row.status !== 'ARCHIVED')
  totals.SHARED = live.filter(row => row.sub === NO_FRAGMENT_KIND.SHARED).length
  totals.PROSE = live.filter(row => row.sub === NO_FRAGMENT_KIND.PROSE).length
  totals.UNBOUND = live.filter(row => row.sub === NO_FRAGMENT_KIND.UNBOUND).length
  totals.CODE = live.filter(row => row.sub === NO_FRAGMENT_KIND.CODE).length
  totals.PAIRING = live.filter(row => row.sub === NO_FRAGMENT_KIND.PAIRING).length
  return { perFile: [...perFile.values()].filter(item => item.OK + item.DRIFT + item.MISMATCH + item['NO-FRAGMENT'] + item['FILE-MISSING'] + item.ARCHIVED > 0), totals }
}

const UNCOVERED = [
  '设计稿标识与行号跨行书写（标识在上一行、行号在下一行）',
  '旧稿 `ui-redesign-main.html` 等非 v2 设计稿的行号',
  '同一行里多稿混排但标识只出现一次（如 `main-v2 L24/L223` 的第二个行号按「最近前置标识」归属）',
  '目录级引用（`modules.json` 之类不带行号的路径）、JSON 字段值里的行号',
  '括号里裸写散文的注释（如 `（外宽 240 / 206）`）→ 仍记 NO-FRAGMENT，不猜',
  '一段括号被同一行多个行号引用共用 → 记 NO-FRAGMENT 且子类为 SHARED-PARENTHESIS，不按位置分配（分配属语义猜测）',
  '`M12（478–487）` 括号里的数字不参与比对：行区间以 final-lines 权威表为准，不校验文档写的数字是否与表一致',
  'final-lines 的编号定义行本身（`| M12 | … |`）不当作锚点，由 `final-lines-audit.cjs` 校验',
]

const baselineKey = row => `${row.status} :: ${row.doc} :: ${row.target} :: ${row.fragment ?? ''}`

/**
 * 棘轮键（P1 门禁收敛）：四类阻断（MISMATCH/DRIFT/NO-FRAGMENT/FILE-MISSING）全部参与，
 * 去掉行号后再比对——代码位移只会让同一个锚点换行号，不应被算成「新增债务」。
 * 与 MISMATCH 基线不同，棘轮不豁免任何类别，只拦「新增」，存量必须单调减少。
 */
const ratchetKey = row => `${row.status} :: ${row.doc} :: ${String(row.target).replace(/L?\d+(?:\s*[-–—]\s*L?\d+)?/g, '#')} :: ${row.fragment ?? ''}`
const RATCHET = 'verify-report/anchors-ratchet.json'

const resolvePath = (value, fallback) => path.resolve(ROOT, value ?? fallback)

function loadBaseline(file) {
  if (!fs.existsSync(file)) return null
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return new Set(Array.isArray(data.items) ? data.items : [])
  } catch (error) {
    throw new Error(`基线文件无法解析：${rel(file)}（${error.message}）`)
  }
}

/** 归档清单：{ files: [相对路径] }；文件不存在时返回空集合。 */
function loadArchive(file) {
  if (!fs.existsSync(file)) return new Set()
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const list = Array.isArray(data.files) ? data.files : []
    return new Set(list.map(item => (typeof item === 'string' ? item : item.path)).filter(Boolean))
  } catch (error) {
    throw new Error(`归档清单无法解析：${rel(file)}（${error.message}）`)
  }
}

function writeBaseline(file, items) {
  const payload = { tool: 'anchors-check', version: 1, generatedAt: new Date().toISOString(), count: items.length, items }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`)
  return payload
}

function main() {
  const argv = process.argv.slice(2)
  const flag = name => argv.some(arg => arg === name || arg.startsWith(`${name}=`))
  const valueOf = name => {
    const hit = argv.find(arg => arg.startsWith(`${name}=`))
    return hit ? hit.slice(name.length + 1) : null
  }
  const asJson = flag('--json')
  const showAll = flag('--all')
  const updateBaseline = flag('--update-baseline')
  const useBaseline = flag('--baseline')
  const updateRatchet = flag('--update-ratchet')
  const useRatchet = flag('--ratchet')

  const baseIndex = buildBaseIndex()
  const registry = loadFinalLines()
  const { docs, anchors } = analyze(baseIndex, registry)
  const archiveFile = resolvePath(valueOf('--archive'), ARCHIVE)
  const archivedDocs = loadArchive(archiveFile)
  for (const row of anchors) if (archivedDocs.has(row.doc)) row.status = 'ARCHIVED'
  const { perFile, totals } = summarize(docs, anchors)
  const ok = anchors.filter(row => row.status === 'OK')
  const drifts = anchors.filter(row => row.status === 'DRIFT')
  const mismatches = anchors.filter(row => row.status === 'MISMATCH')
  const missing = anchors.filter(row => row.status === 'FILE-MISSING')
  const noFragment = anchors.filter(row => row.status === 'NO-FRAGMENT')
  const archivedRows = anchors.filter(row => row.status === 'ARCHIVED')

  if (updateBaseline) {
    const file = resolvePath(valueOf('--update-baseline'), BASELINE)
    const items = [...new Set(mismatches.map(baselineKey))].sort()
    writeBaseline(file, items)
    console.log(`基线已写入 ${rel(file)}：${items.length} 条 MISMATCH（键 = 状态 + 文件 + 锚点 + 期望片段，不含行号）；DRIFT/NO-FRAGMENT/FILE-MISSING 不允许进入豁免基线`)
    return 0
  }

  if (updateRatchet) {
    const file = resolvePath(valueOf('--update-ratchet'), RATCHET)
    const items = [...new Set(anchorsBlockingRows(anchors).map(ratchetKey))].sort()
    writeBaseline(file, items)
    console.log(`棘轮基线已写入 ${rel(file)}：${items.length} 条阻断（MISMATCH ${mismatches.length} / DRIFT ${drifts.length} / NO-FRAGMENT ${noFragment.length} / FILE-MISSING ${missing.length}）；键已去行号，只用于拦「新增」`)
    return 0
  }

  if (useRatchet) {
    const file = resolvePath(valueOf('--ratchet'), RATCHET)
    const frozen = loadBaseline(file)
    if (!frozen) {
      console.error(`棘轮基线不存在：${rel(file)}；先跑 npm run anchors:check:ratchet:update`)
      return 1
    }
    const blocking = anchorsBlockingRows(anchors)
    const current = new Set(blocking.map(ratchetKey))
    const added = [...current].filter(key => !frozen.has(key)).sort()
    const fixed = [...frozen].filter(key => !current.has(key)).sort()
    if (asJson) {
      console.log(JSON.stringify({
        ratchet: rel(file), frozen: frozen.size, current: current.size,
        totals: { mismatch: mismatches.length, drift: drifts.length, noFragment: noFragment.length, missing: missing.length },
        added, fixed,
      }, null, 2))
    } else {
      console.log(`棘轮比对：${rel(file)}`)
      console.log(`存量 ${frozen.size} 条 / 当前 ${current.size} 条 → 新增 ${added.length} 条，减少 ${fixed.length} 条`)
      console.log(`分项 MISMATCH=${mismatches.length} / DRIFT=${drifts.length} / NO-FRAGMENT=${noFragment.length} / FILE-MISSING=${missing.length}`)
      if (added.length) {
        console.log(`\n【新增阻断 ${added.length}】拦下（棘轮不允许新增，必须修掉或先经人工裁决归档）`)
        for (const key of added) console.log(`+ ${key}`)
      }
      if (fixed.length) console.log(`\n【已修掉 ${fixed.length}】（存量单调减少，允许；需要重冻基线时跑 npm run anchors:check:ratchet:update）`)
      console.log(`\n说明：棘轮只拦新增，不代表文档锚点已全绿；严格闸门仍是 \`npm run anchors:check\`（当前 ${blocking.length} 项阻断清零前保持红）`)
    }
    return added.length ? 1 : 0
  }

  if (useBaseline) {
    const file = resolvePath(valueOf('--baseline'), BASELINE)
    const frozen = loadBaseline(file)
    if (!frozen) {
      console.error(`基线不存在：${rel(file)}；先跑 npm run anchors:check -- --update-baseline`)
      return 1
    }
    const blocking = anchorsBlockingRows(anchors)
    const hardBlocking = blocking.filter(row => row.status !== 'MISMATCH')
    const current = new Set(mismatches.map(baselineKey))
    const added = [...current].filter(key => !frozen.has(key)).sort()
    // 归档文档整体退出比对，不计入「减少」，避免归档被误读成已修。
    const fixed = [...frozen].filter(key => !current.has(key) && !archivedDocs.has(key.split(' :: ')[1])).sort()
    if (asJson) {
      console.log(JSON.stringify({ baseline: rel(file), frozen: frozen.size, current: current.size, drift: drifts.length, hardBlocking, added, fixed }, null, 2))
    } else {
      console.log(`基线比对：${rel(file)}`)
      console.log(`基线 ${frozen.size} 条 / 当前 ${current.size} 条 → 新增 ${added.length} 条，减少 ${fixed.length} 条`)
      console.log(`严格阻断 DRIFT=${drifts.length} / NO-FRAGMENT=${noFragment.length} / FILE-MISSING=${missing.length}（不参与基线豁免）`)
      if (hardBlocking.length) console.log(`严格状态阻断 ${hardBlocking.length} 条（基线不能豁免）`)
      if (added.length) {
        console.log(`\n【新增 MISMATCH ${added.length}】拦下（不允许新增）`)
        for (const key of added) console.log(`+ ${key}`)
      }
      if (fixed.length) {
        console.log(`\n【已修掉 ${fixed.length}】（允许，基线不强制同步；需要冻结新基线时跑 --update-baseline）`)
        for (const key of fixed) console.log(`- ${key}`)
      }
    }
    return added.length || hardBlocking.length ? 1 : 0
  }

  if (asJson) {
    const blocking = anchorsBlockingRows(anchors)
    console.log(JSON.stringify({ scanned: docs.length, anchors: anchors.length, blocking, archived: { file: rel(archiveFile), docs: archivedRows.length ? new Set(archivedRows.map(row => row.doc)).size : 0, anchors: archivedRows.length }, finalLines: registry.size, totals, perFile, uncovered: UNCOVERED, detail: anchors }, null, 2))
    return blocking.length ? 1 : 0
  }

  console.log('锚点校验（只读）')
  console.log(`扫描 ${docs.length} 个 .md，抽出 ${anchors.length} 个锚点（设计稿 ${anchors.filter(row => row.kind === 'design').length} / 条目 ${anchors.filter(row => row.kind === 'item').length} / 代码 ${anchors.filter(row => row.kind === 'code').length}）`)
  console.log(`final-lines 编号表：${registry.size} 条（M/N/S）`)
  console.log(`归档清单：${rel(archiveFile)}（${archivedDocs.size} 份 / ${archivedRows.length} 个锚点，已单列 ARCHIVED，不参与其余统计）`)
  console.log('\n【按文件聚合】')
  console.log('文件'.padEnd(46) + 'OK'.padStart(5) + 'DRIFT'.padStart(7) + 'MISMATCH'.padStart(10) + 'NO-FRAGMENT'.padStart(13) + 'FILE-MISSING'.padStart(14) + 'ARCHIVED'.padStart(10))
  for (const row of perFile) {
    console.log(row.file.padEnd(46) + String(row.OK).padStart(5) + String(row.DRIFT).padStart(7) + String(row.MISMATCH).padStart(10) + String(row['NO-FRAGMENT']).padStart(13) + String(row['FILE-MISSING']).padStart(14) + String(row.ARCHIVED).padStart(10))
  }

  if (drifts.length) {
    console.log(`\n【DRIFT ${drifts.length}】片段唯一命中、行号位移（严格阻断；仅列前 8 条偏移最大的）`)
    const top = [...drifts].sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta)).slice(0, 8)
    for (const row of top) console.log(`${row.doc}:${row.docLine} → ${row.target} | 实际 L${row.realLine} | Δ${row.delta > 0 ? '+' : ''}${row.delta} | ${row.fragment}`)
  }
  if (mismatches.length) {
    console.log(`\n【MISMATCH ${mismatches.length}】文件:行 → 锚点 | 期望片段 | 实际位置`)
    for (const row of mismatches) console.log(`${row.doc}:${row.docLine} → ${row.target} | ${row.fragment} | ${row.detail}`)
  }
  if (missing.length) {
    console.log(`\n【FILE-MISSING ${missing.length}】文件:行 → 锚点 | 原因`)
    for (const row of missing) console.log(`${row.doc}:${row.docLine} → ${row.target} | ${row.detail}`)
  }
  if (noFragment.length) {
    console.log(`\n【NO-FRAGMENT ${noFragment.length}】文件:行 → 锚点（同簇取不到可用片段，未判）`)
    for (const row of noFragment) console.log(`${row.doc}:${row.docLine} → ${row.target}${row.sub ? ` [${row.sub}]` : ''}`)
    console.log('\n【NO-FRAGMENT 子类】单独计数，不并入 MISMATCH')
    console.log('文件'.padEnd(46) + 'SHARED-PARENTHESIS'.padStart(18) + 'PROSE'.padStart(7) + 'UNBOUND'.padStart(9) + 'CODE'.padStart(7) + 'PAIRING'.padStart(9))
    for (const row of perFile) {
      if (!row.SHARED && !row.PROSE && !row.UNBOUND && !row.CODE && !row.PAIRING) continue
      console.log(row.file.padEnd(46) + String(row.SHARED).padStart(18) + String(row.PROSE).padStart(7) + String(row.UNBOUND).padStart(9) + String(row.CODE).padStart(7) + String(row.PAIRING).padStart(9))
    }
  }
  if (archivedRows.length) {
    console.log(`\n【ARCHIVED ${archivedRows.length}】历史归档：${archivedDocs.size} 份文件，锚点未经校验，仅计数不判定`)
    for (const row of perFile) {
      if (!row.ARCHIVED) continue
      console.log(`${row.file} | ${row.ARCHIVED} 个锚点（整份转入归档，不参与 OK/MISMATCH/NO-FRAGMENT 统计）`)
    }
  }
  if (showAll && ok.length) {
    console.log(`\n【OK ${ok.length}】`)
    for (const row of ok) console.log(`${row.doc}:${row.docLine} → ${row.target} | ${row.fragment}`)
  }

  console.log('\n【未覆盖写法】')
  for (const item of UNCOVERED) console.log(`- ${item}`)
  const blocking = anchorsBlockingRows(anchors)
  console.log(`\n合计 OK=${totals.OK} DRIFT=${totals.DRIFT} MISMATCH=${totals.MISMATCH} NO-FRAGMENT=${totals['NO-FRAGMENT']}（SHARED-PARENTHESIS=${totals.SHARED} / PROSE=${totals.PROSE} / UNBOUND=${totals.UNBOUND} / CODE=${totals.CODE} / PAIRING-UNCERTAIN=${totals.PAIRING}） FILE-MISSING=${totals['FILE-MISSING']} ARCHIVED=${totals.ARCHIVED}`)
  console.log(`闸门：live 阻断项=${blocking.length}（DRIFT/MISMATCH/NO-FRAGMENT/FILE-MISSING 均需为 0 才算过）。`)
  return blocking.length ? 1 : 0
}

process.exitCode = main()
