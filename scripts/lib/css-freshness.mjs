// CSS 分片生成链的单一实现：分片解析、拼接、归一化、新鲜度校验（F3②）。
// 任何需要「style.css 是否与分片一致」的地方都从这里取，不得各自实现一份。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/** 分片/生成物注释：只允许这一种归属注释，其余注释按内容参与比对 */
const MARK_RE = /^\s*\/\*\s*(?:slice|generated|owner):/
/** 生成 banner：写在 style.css 第 2 行，拼接产物本身不含此行 */
export const GENERATED_BANNER =
  '/* generated: 由 src/client/styles/*.css 按 manifest.ranges 拼接，禁止手改（见 B 文档 F2/F3）。 */'

export const STYLE_CSS = 'src/client/style.css'
export const STYLES_DIR = 'src/client/styles'
export const MANIFEST_FILE = 'src/client/styles/manifest.json'

/** theme.css 在 style.css 里的引入行；内嵌拼接时去掉，避免重复引入。 */
export const THEME_IMPORT = "@import './theme.css';"
/** 内嵌 CSS 的唯一拼接：theme + style（去 import）。gen 脚本与 build 共用，不各写一份。 */
export function embeddedDatabaseCss(themeCss, styleCss) {
  return themeCss + styleCss.replace(THEME_IMPORT, '')
}

/**
 * 归一化：删除归属注释行（slice/generated/owner）与行尾空白，其余字节（缩进、换行、声明顺序）全部保留。
 * 两侧必须用同一个 norm 才能比较。
 */
export function norm(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, '').replace(/[ \t]+$/, ''))
    .filter((line) => !MARK_RE.test(line))
    .join('\n')
}

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 行号→字符偏移：offsets[i] 为第 i+1 行起点，offsets[lines] 为文件末尾 */
export function lineOffsets(text) {
  const offsets = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') offsets.push(i + 1)
  return offsets
}

export function readManifest(root = process.cwd()) {
  const file = path.join(root, MANIFEST_FILE)
  if (!fs.existsSync(file)) throw new Error(`manifest 缺失: ${MANIFEST_FILE}`)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function sliceFileOf(range) {
  return path.join(STYLES_DIR, range.file)
}

/** 读一个分片文件，去掉首行 slice 注释，返回正文字节 */
export function readSlice(range, root = process.cwd()) {
  const file = path.join(root, sliceFileOf(range))
  if (!fs.existsSync(file)) throw new Error(`分片缺失: ${sliceFileOf(range)}`)
  const text = fs.readFileSync(file, 'utf8')
  const firstLine = text.split('\n', 1)[0]
  if (!/^\/\*\s*slice:/.test(firstLine)) {
    throw new Error(`分片首行缺少 slice 注释: ${sliceFileOf(range)}`)
  }
  return text.slice(firstLine.length + 1)
}

/** 按 manifest.ranges 平铺拼接，返回分片正文与合并结果（不含 banner） */
export function concatSlices(manifest, root = process.cwd()) {
  return manifest.ranges.map((range) => readSlice(range, root)).join('')
}

/** style.css 的期望内容：第 1 行 import 之后插入 banner */
export function expectedStyleCss(manifest, root = process.cwd()) {
  const body = concatSlices(manifest, root)
  const idx = body.indexOf('\n')
  if (idx < 0) throw new Error('拼接结果为空')
  return `${body.slice(0, idx + 1)}${GENERATED_BANNER}\n${body.slice(idx + 1)}`
}

/**
 * 每片在 style.css 中的实际落位（1 基）：第 1 片从 1 起；生成 banner 插在第 2 行，
 * 所以第 1 片的区间比 body 多 1 行，其后按 body 行数顺序累加。
 * 行号只在这里算一次，styleCssLineMap / checkRangeCoverage / syncRangeSpans 共用，不另写拼装逻辑。
 */
export function sliceLayout(manifest, root = process.cwd()) {
  const layout = []
  let cursor = 1
  manifest.ranges.forEach((range, index) => {
    const lines = readSlice(range, root).split('\n')
    if (lines[lines.length - 1] === '') lines.pop()
    if (!lines.length) throw new Error(`分片为空: ${range.file}`)
    const start = cursor
    const end = start + lines.length - 1 + (index === 0 ? 1 : 0)
    layout.push({ file: range.file, owner: range.owner, start, end, lines })
    cursor = end + 1
  })
  if (!layout.length) throw new Error('拼接结果为空')
  return layout
}

/**
 * style.css 行号 → 分片:行号（1 基，下标 0 对应第 1 行）。
 * 与 expectedStyleCss 共用 readSlice + manifest.ranges 顺序，保证映射和实际拼接同源。
 * 第 2 行是生成 banner（file 为 null）；分片的 sliceLine 是分片文件内的真实行号（首行 slice 注释算第 1 行）。
 */
export function styleCssLineMap(manifest, root = process.cwd()) {
  const entries = []
  for (const slice of sliceLayout(manifest, root)) {
    slice.lines.forEach((text, index) => entries.push({ file: slice.file, owner: slice.owner, sliceLine: index + 2, text }))
  }
  const map = [entries[0], { file: null, owner: null, sliceLine: null, text: GENERATED_BANNER }, ...entries.slice(1)]
  map.forEach((entry, index) => { entry.line = index + 1 })
  return map
}

/**
 * ranges 的 start/end 必须等于分片实际落位：连续、无洞、无重叠，且 body 行数与分片实际行数一致。
 * 旧实现只比「上一片 end+1 = 这片 start」，manifest 整体偏移时仍然过，是假绿。
 * 每片最多报一条：分片名 + 声明区间/body + 实际区间/body + span 偏差 + 起点偏差。
 */
export function checkRangeCoverage(manifest, root = process.cwd()) {
  const problems = []
  sliceLayout(manifest, root).forEach((slice, index) => {
    const range = manifest.ranges[index]
    // 第 1 片区间含 banner，比较 body 行数时要扣掉
    const declaredBody = range.end - range.start + 1 - (index === 0 ? 1 : 0)
    const bodyLines = slice.lines.length
    if (range.start === slice.start && range.end === slice.end && declaredBody === bodyLines) return
    problems.push(
      `${slice.file}: 声明 ${range.start}-${range.end}（body ${declaredBody} 行）≠ 实际 ${slice.start}-${slice.end}（body ${bodyLines} 行；span 偏差 ${declaredBody - bodyLines}，起点偏差 ${range.start - slice.start}）`,
    )
  })
  return problems
}

/**
 * 把 ranges 的 start/end 回写为分片实际落位（唯一写入口由 gen-database-css 调用）。
 * 行号真相只来自分片 + 数组顺序，manifest 里的 start/end 是派生缓存，不手写。
 */
export function syncRangeSpans(manifest, root = process.cwd()) {
  const layout = sliceLayout(manifest, root)
  let changed = 0
  manifest.ranges.forEach((range, index) => {
    if (range.start !== layout[index].start || range.end !== layout[index].end) changed += 1
    range.start = layout[index].start
    range.end = layout[index].end
  })
  return changed
}

/** 首个差异行（1 基），用于失败信息定位 */
export function firstDiffLine(a, b) {
  const la = a.split('\n')
  const lb = b.split('\n')
  const n = Math.max(la.length, lb.length)
  for (let i = 0; i < n; i++) if (la[i] !== lb[i]) return i + 1
  return 0
}

/** F3②：磁盘 style.css 必须与「当前分片拼接」一致 */
export function checkFreshness(root = process.cwd()) {
  const manifest = readManifest(root)
  const expected = expectedStyleCss(manifest, root)
  const file = path.join(root, STYLE_CSS)
  if (!fs.existsSync(file)) return { ok: false, message: `stale-style-css: 缺失 ${STYLE_CSS}` }
  const actual = fs.readFileSync(file, 'utf8')
  if (sha256(norm(actual)) === sha256(norm(expected))) return { ok: true, message: 'style.css 与分片一致' }
  return {
    ok: false,
    message: `stale-style-css: 首个差异行 ${firstDiffLine(norm(expected), norm(actual))}，请跑 npm run style:build`,
  }
}

/** F3①：迁移期一次性校验——分片拼接必须与冻结件逐字节等价 */
export function checkFrozenEquivalence(manifest, root = process.cwd()) {
  const frozenFile = path.join(root, manifest.frozen)
  const frozen = fs.readFileSync(frozenFile, 'utf8')
  const concat = concatSlices(manifest, root)
  const a = norm(frozen)
  const b = norm(concat)
  if (sha256(a) === sha256(b)) return { ok: true, message: `norm(concat) === norm(frozen) (${sha256(a)})` }
  return { ok: false, message: `style-not-equivalent: 首个差异行 ${firstDiffLine(a, b)}` }
}

if (process.argv[1] && process.argv[1].endsWith('css-freshness.mjs')) {
  const result = checkFreshness()
  console.log(`[css-freshness] ${result.message}`)
  process.exit(result.ok ? 0 : 1)
}
