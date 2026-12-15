/**
 * 设计门禁的共用扫描工具（`test/design/*.test.mjs` 专用，不是测试文件本体）。
 *
 * 只做五件事：列扫描面、剥注释、抽几何字面量、读写基线/快照、比基线棘轮。
 *
 * 扫描面固定为 `src/client/**`，排除两类：
 * 1. 不归门禁管的目录：`design/`（档位表自身）、`vendor/`、`node_modules/`、`lib/`、`.git`；
 * 2. 生成物：`style-css.ts`（`style.css` 的字符串副本）与 `theme.css`
 *    （`defaultThemeCss()` 的产物）。这两份逐字复制了整份 CSS 与全部色值，
 *    扫进来会算出上千条假违规，真违规反而被埋掉。
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 仓库根（`test/design/` 往上两层）。 */
export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** L3 只扫 JS/TS 源：样式全在 `style.css`，它由 `style:build:check` 与 style gate 管。 */
export const SCRIPT_EXTENSIONS = ['.ts', '.tsx']

/** 裸 hex / 前缀扫描额外吃 CSS 原文（`style.css` 是手写层，必须被扫到）。 */
export const STYLE_EXTENSIONS = ['.css']

/** 不扫的目录名（任一层命中即整棵剪掉）。 */
const SKIP_DIRECTORIES = new Set(['design', 'vendor', 'node_modules', 'lib', '.git'])

/** 生成物：路径（posix，相对仓库根）命中即跳过。 */
export const GENERATED_FILES = new Set(['src/client/style-css.ts', 'src/client/theme.css'])

function walk(directory, collected, extensions) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue
      walk(join(directory, entry.name), collected, extensions)
      continue
    }
    if (!extensions.some(extension => entry.name.endsWith(extension))) continue
    collected.push(join(directory, entry.name))
  }
  return collected
}

/**
 * 扫描面上的源文件（相对路径，posix 分隔符，按字典序）。
 * `withStyles: true` 时把 `.css` 也纳入（裸 hex 与 `--db-*` 追踪需要）。
 */
export function listClientSources({ withStyles = false } = {}) {
  const extensions = withStyles ? [...SCRIPT_EXTENSIONS, ...STYLE_EXTENSIONS] : SCRIPT_EXTENSIONS
  const root = join(REPO_ROOT, 'src', 'client')
  return walk(root, [], extensions)
    .map(absolute => relative(REPO_ROOT, absolute).split(sep).join('/'))
    .filter(file => !GENERATED_FILES.has(file))
    .sort()
}

export function readRepoFile(relativePath) {
  return readFileSync(join(REPO_ROOT, relativePath), 'utf8')
}

/**
 * 剥掉 `//` 与 `/* *\/` 注释，保留换行数（行号与原文对齐）。
 * 走字符状态机而不是正则：`'http://…'` 这类字符串里的 `//` 不是注释，
 * 直接按行正则切会截断后半行、把真违规藏掉。
 */
export function stripComments(text) {
  let out = ''
  let index = 0
  let quote = ''
  while (index < text.length) {
    const character = text[index]
    const next = text[index + 1]
    if (quote) {
      out += character
      if (character === '\\') {
        out += next ?? ''
        index += 2
        continue
      }
      if (character === quote) quote = ''
      index += 1
      continue
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character
      out += character
      index += 1
      continue
    }
    if (character === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') {
        out += ' '
        index += 1
      }
      continue
    }
    if (character === '/' && next === '*') {
      out += '  '
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        out += text[index] === '\n' ? '\n' : ' '
        index += 1
      }
      out += '  '
      index += 2
      continue
    }
    out += character
    index += 1
  }
  return out
}

/** 规范化键名：CSS 短横线写法与 JS 驼峰写法归一到同一个键。 */
const KEY_ALIASES = new Map([
  ['font-size', 'fontSize'],
  ['fontSize', 'fontSize'],
  ['min-height', 'minHeight'],
  ['minHeight', 'minHeight'],
  ['border-radius', 'borderRadius'],
  ['borderRadius', 'borderRadius'],
  ['padding', 'padding'],
  ['gap', 'gap'],
  ['height', 'height'],
])

/**
 * 抽一条声明里的数值字面量。
 * 取到 `;` / 换行 / `,` / `}` 为止；`var(...)`、`auto`、`inherit` 这类非字面量跳过。
 */
const DECLARATION = /(?<![-\w])(font-size|fontSize|min-height|minHeight|border-radius|borderRadius|padding|gap|height)\s*:\s*([^;\n,}]*)/g
const NUMBER = /^-?\d+(?:\.\d+)?(?:[a-z%]*)$/i

function literalNumbers(raw) {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '')
  if (!cleaned) return []
  const tokens = cleaned.split(/\s+/)
  const numbers = []
  for (const token of tokens) {
    if (!NUMBER.test(token)) return []
    numbers.push(token)
  }
  return numbers
}

/**
 * 内联 SVG 的 `width` / `height` 是 viewBox 坐标，不是盒子高（`icon` 档管的是命中区），
 * 一律不算档位字面量。判定只看同一行的元素名，够用且不会漏掉真实盒子。
 */
const SVG_GEOMETRY = /\bh\(\s*['"](?:svg|rect|path|circle|ellipse|line|polygon|polyline|g)['"]|viewBox/

/**
 * L3 扫描：抓 `fontSize` / `height` / `minHeight` / `padding` / `gap` / `borderRadius`
 * 的字面量（CSS 文本里的短横线写法同样命中），返回带 `record` 串的明细。
 * `record` 形如 `file:line:key:value`。
 */
export function collectTierLiterals(files) {
  const records = []
  for (const file of files) {
    const lines = stripComments(readRepoFile(file)).split('\n')
    for (const [offset, line] of lines.entries()) {
      if (SVG_GEOMETRY.test(line)) continue
      DECLARATION.lastIndex = 0
      let match = DECLARATION.exec(line)
      while (match !== null) {
        const key = KEY_ALIASES.get(match[1])
        for (const value of literalNumbers(match[2])) {
          records.push({ file, line: offset + 1, key, value, record: `${file}:${offset + 1}:${key}:${value}` })
        }
        match = DECLARATION.exec(line)
      }
    }
  }
  return records
}

/** 只取数值（`10px` → 10；`100%` → 100，单位不参与比较）。 */
export function numberOf(value) {
  return Number.parseFloat(value)
}

/** 按文件分组统计（仅供汇报与基线自检用）。 */
export function countByFile(records) {
  const counts = {}
  for (const record of records) {
    const file = String(record).split(':')[0]
    counts[file] = (counts[file] ?? 0) + 1
  }
  return counts
}

/* ------------------------------------------------------------------ token 层 */

/** 几何/字体块在 `style.css` 的那一行（P7 §2.1 注 4 记作「`style.css:70`」）。 */
const GEOMETRY_ANCHOR = '--db-h-ctl'

/** 调色板定义层。 */
export const PALETTE_FILE = 'src/client/workspace/parts/theme/theme-tokens.ts'

/**
 * `--db-*` 的两个合法定义处：
 * 1. `theme-tokens.ts` 的键（56 个色键 + 几何键 + 圆角别名）；
 * 2. `style.css` 的几何块——按锚点 `--db-h-ctl` 定位那一行，不写死行号
 *    （B5 动前后语句时行号会漂，锚点不会）。
 * 其余任何位置声明或引用 `--db-*` 都是「第四处定义」，按违规处理。
 */
export function collectDbTokens() {
  const palette = new Set(
    [...readRepoFile(PALETTE_FILE).matchAll(/'(--db-[a-z0-9-]+)'\s*:/g)].map(match => match[1]),
  )
  let geometry = new Set()
  for (const line of readRepoFile('src/client/style.css').split('\n')) {
    if (!line.includes(`${GEOMETRY_ANCHOR}:`)) continue
    if (!line.includes('.db-workbench{')) continue
    geometry = new Set([...line.matchAll(/(--db-[a-z0-9-]+)\s*:/g)].map(match => match[1]))
    break
  }
  return { palette, geometry, all: new Set([...palette, ...geometry]) }
}

/* ------------------------------------------------------------------ 快照/基线 */

export function readJson(relativePath) {
  return JSON.parse(readRepoFile(relativePath))
}

export function writeJson(relativePath, value) {
  const absolute = join(REPO_ROOT, relativePath)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

export function hasRepoFile(relativePath) {
  return existsSync(join(REPO_ROOT, relativePath))
}

/**
 * 基线棘轮：新增即红，消失只提示（历史债还掉了不算失败）。
 * `current` / `baseline` 都是 `file:line:key:value` 字符串。
 *
 * 比对按「去掉行号的同一条记录」计数（多重集），不按行号：文件上面插一行
 * 会让所有行号顺移，按行号比会把整份基线都报成增删，等于逼人重生成基线、门禁失效。
 * 计数保留：同一个 `file:key:value` 多出一处仍然红。
 */
export function compareWithBaseline(current, baseline) {
  const identity = record => String(record).replace(/^([^:]+):\d+:/, '$1:')
  const countOf = list => {
    const counts = new Map()
    for (const record of list) {
      const key = identity(record)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return counts
  }
  const budget = countOf(baseline)
  const added = []
  for (const record of current) {
    const key = identity(record)
    const left = budget.get(key) ?? 0
    if (left > 0) budget.set(key, left - 1)
    else added.push(record)
  }
  const seen = countOf(current)
  const resolved = baseline.filter(record => {
    const key = identity(record)
    const left = seen.get(key) ?? 0
    if (left > 0) {
      seen.set(key, left - 1)
      return false
    }
    return true
  })
  return { added, resolved }
}
