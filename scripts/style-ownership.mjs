// style.css 分片归属：候选区间（--plan）、一次性迁移（--emit）、F1–F5 校验（默认）。
// 归属判定：按「上下文优先」取选择器里第一个可识别类名所属模块；@media/@container/@keyframes 整块落在同一片。
// 片界只能落在两条顶层规则之间；分片正文是冻结件的连续字节区间，拼接后与冻结件逐字节等价。
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'
import {
  norm,
  sha256,
  lineOffsets,
  concatSlices,
  checkFreshness,
  checkFrozenEquivalence,
  readManifest,
  MANIFEST_FILE,
  STYLES_DIR,
  STYLE_CSS,
} from './lib/css-freshness.mjs'

const ROOT = process.cwd()
const FROZEN = '.trae/documents/ui-verification/stage-c/baseline/style-frozen.css'
const CHANGED_BASELINE = '.trae/documents/ui-verification/stage-c/baseline/changed-files.json'
const MODULES_JSON = '.trae/documents/ui-verification/stage-c/modules.json'
const IMPORTANT_BASELINE = 'scripts/style-ownership.important-counts.json'
const GENERATED = ['src/client/style.css', 'src/client/style-css.ts', 'src/client/theme.css']

// 归属表：顺序即优先级。左→右取第一个命中的类名（页面/组件祖先优先，基础件兜底 m14）
const OWNER_RULES = [
  ['m12', ['db-kafka']],
  ['m13', ['db-redis', 'db-nacos', 'db-oracle', 'db-config-diff', 'db-merge', 'db-similar-table', 'db-command-editor', 'db-command-console']],
  ['m11', ['db-queries', 'db-knowledge', 'db-template', 'db-ai', 'db-save-experience']],
  ['m10', ['db-object', 'db-field-detail', 'db-structure', 'db-create-fields', 'db-table-tree']],
  ['m08', ['db-grid-search', 'db-cell-detail', 'db-cell-preview', 'db-sql-result-foot', 'db-query-result-foot', 'db-object-result-foot', 'db-unknown']],
  ['m07', ['db-grid', 'db-data-grid', 'db-row-number', 'db-cell-text', 'db-column-head', 'db-column-comment', 'db-column-resizer', 'db-result-summary', 'db-table']],
  ['m06', ['db-result-tabs', 'db-query-result-tabs', 'db-query-tabs', 'db-query-tab', 'db-query-result-head', 'db-result-restore', 'db-sql-result', 'db-query-result-frame', 'db-query-result-status', 'db-query-result-actions', 'db-query-result-secondary', 'db-query-result-body', 'db-query-result-summary', 'db-query-result-hint', 'db-query-result-search-slot']],
  ['m05', ['db-editor', 'cm-', 'db-sql-editor']],
  ['m04', ['db-search-select', 'db-listbox', 'db-floating', 'db-popover', 'db-dropdown', 'db-template-picker', 'db-folder-choice', 'db-schema', 'db-operation-menu', 'db-menu-owner', 'db-table-picker']],
  ['m02', ['db-tree', 'db-conn-tree', 'db-catalog', 'db-search-tree', 'db-dialect', 'db-schema-tree', 'db-twist']],
  ['m01', ['db-sidebar', 'db-conn-search', 'db-connection']],
  ['m03', ['db-sql', 'db-execution', 'db-maintenance', 'db-run', 'db-cmd']],
  ['m09', ['db-shell', 'db-tab-body', 'db-pane-gutter', 'db-main', 'db-detail-object', 'db-workspace-toast', 'db-workspace', 'db-task-strip', 'db-retained', 'db-detail-rail', 'db-detail-tab', 'db-status']],
]

function ownerOfToken(token) {
  for (const [owner, prefixes] of OWNER_RULES) {
    if (prefixes.some((p) => token === p || token.startsWith(p + '-'))) return owner
  }
  return null
}

function ownerOfHead(head) {
  const tally = new Map()
  for (const branch of head.split(',')) {
    const tokens = (branch.match(/\.[a-zA-Z][a-zA-Z0-9_-]*/g) ?? []).map((t) => t.slice(1))
    let hit = null
    for (const t of tokens) { hit = ownerOfToken(t); if (hit) break }
    const key = hit ?? 'm14'
    tally.set(key, (tally.get(key) ?? 0) + 1)
  }
  return [...tally].sort((a, b) => b[1] - a[1])[0][0]
}

/** 顶层单元（顶层规则或整块 at-rule），返回字符区间 */
export function parseUnits(text) {
  const units = []
  let i = 0, depth = 0, unitStart = -1, inComment = false, inString = null
  while (i < text.length) {
    const ch = text[i], next = text[i + 1]
    if (inComment) { if (ch === '*' && next === '/') { inComment = false; i += 2; continue } i++; continue }
    if (inString) { if (ch === '\\') { i += 2; continue } if (ch === inString) inString = null; i++; continue }
    if (ch === '/' && next === '*') { inComment = true; i += 2; continue }
    if (ch === '"' || ch === "'") { inString = ch; i++; continue }
    if (ch === '{') { if (depth === 0 && unitStart < 0) unitStart = i; depth++; i++; continue }
    if (ch === '}') {
      depth--; i++
      if (depth === 0 && unitStart >= 0) { units.push({ start: unitStart, end: i, text: text.slice(unitStart, i) }); unitStart = -1 }
      continue
    }
    if (depth === 0 && unitStart < 0 && !/\s/.test(ch)) unitStart = i
    i++
  }
  return units
}

function ownerOfUnit(unit) {
  const head = unit.text.slice(0, unit.text.indexOf('{'))
  if (!head.trim().startsWith('@')) return ownerOfHead(head)
  const inner = unit.text.slice(unit.text.indexOf('{') + 1)
  const tally = new Map()
  for (const m of inner.matchAll(/(^|})[^{}@]+{/g)) {
    const own = ownerOfHead(m[0].replace(/^}/, '').replace(/\{$/, '').trim())
    tally.set(own, (tally.get(own) ?? 0) + 1)
  }
  return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'm14'
}

/** 由冻结件算出候选区间：连续、无洞、无重叠覆盖 [1,末行] */
export function planRanges(text) {
  const offsets = lineOffsets(text)
  const totalLines = offsets.length
  const lineOf = (pos) => {
    let lo = 0, hi = offsets.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offsets[mid] <= pos) lo = mid; else hi = mid - 1 }
    return lo + 1
  }
  const ranges = []
  for (const unit of parseUnits(text)) {
    const owner = ownerOfUnit(unit)
    const start = lineOf(unit.start)
    const end = lineOf(unit.end - 1)
    const last = ranges[ranges.length - 1]
    if (last && last.owner === owner) last.end = end
    else ranges.push({ owner, start, end })
  }
  ranges.forEach((range, i) => {
    range.start = i === 0 ? 1 : ranges[i - 1].end + 1
    range.end = i === ranges.length - 1 ? totalLines : ranges[i + 1].start - 1
  })
  const counter = new Map()
  for (const range of ranges) {
    const seq = (counter.get(range.owner) ?? 0) + 1
    counter.set(range.owner, seq)
    range.file = `${range.owner}-${String(seq).padStart(2, '0')}.css`
  }
  return { ranges, totalLines }
}

function gitChangedFiles() {
  const out = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' })
  return out.split('\n').map((line) => line.slice(3).trim().replace(/^"|"$/g, '')).filter(Boolean)
}

function isProductPath(file) {
  return /^(src|scripts|test)\//.test(file) || file === 'package.json' || file === '.github/workflows/ci.yml'
}

function emitSliceFiles(plan, frozenText) {
  const offsets = lineOffsets(frozenText)
  const dir = path.join(ROOT, STYLES_DIR)
  fs.mkdirSync(dir, { recursive: true })
  for (const range of plan.ranges) {
    const body = frozenText.slice(offsets[range.start - 1], offsets[range.end] ?? frozenText.length)
    const header = `/* slice: ${range.file} (frozen ${range.start}-${range.end}) */\n`
    fs.writeFileSync(path.join(dir, range.file), header + body)
  }
}

// 同一选择器+声明在冻结件里就重复时，按位置分片后必然跨片；登记 sharedRules 并写明原因
function findDuplicatedRules(manifest) {
  const seen = new Map()
  const dups = []
  for (const range of manifest.ranges) {
    const text = fs.readFileSync(path.join(ROOT, STYLES_DIR, range.file), 'utf8').split('\n').slice(1).join('\n')
    for (const unit of parseUnits(text)) {
      const key = norm(unit.text).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim()
      if (seen.has(key)) dups.push({ selector: key.slice(0, 120), first: seen.get(key), second: range.file })
      else seen.set(key, range.file)
    }
  }
  return dups
}

function selectorParts(unitText) {
  const head = unitText.slice(0, unitText.indexOf('{')).replace(/\/\*[\s\S]*?\*\//g, '')
  return head.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
}

function importantCounts(manifest) {
  const result = {}
  for (const range of manifest.ranges) {
    const text = fs.readFileSync(path.join(ROOT, STYLES_DIR, range.file), 'utf8')
    const bySelector = {}
    let total = 0
    for (const unit of parseUnits(text)) {
      const count = (unit.text.match(/!\s*important/gi) ?? []).length
      if (count === 0) continue
      total += count
      for (const key of selectorParts(unit.text)) bySelector[key] = (bySelector[key] ?? 0) + count
    }
    result[range.file] = { total, bySelector }
  }
  return result
}

function emit() {
  const frozenText = fs.readFileSync(path.join(ROOT, FROZEN), 'utf8')
  const plan = planRanges(frozenText)
  emitSliceFiles(plan, frozenText)
  const manifest = {
    frozen: FROZEN,
    frozenSha256: sha256(frozenText),
    strategy:
      '按位置切分：分片是冻结件的连续字节区间，片界落在两条顶层规则之间，at-rule 容器整块不拆；' +
      '归属按选择器上下文（第一个可识别类名）逐单元判定，同 owner 相邻合并；owner 只影响写集归属，不影响层叠顺序',
    generatedBy: 'scripts/style-ownership.mjs --emit',
    ranges: plan.ranges,
    sharedRules: [],
  }
  const dups = findDuplicatedRules(manifest)
  if (dups.length > 0) {
    manifest.sharedRules = dups.map((d) => ({
      rule: d.selector,
      reason: `冻结件内同一选择器+声明在 ${d.first} 与 ${d.second} 各出现一次，按位置分片后跨片；沿用原值，改动须走跨模块申请`,
    }))
  }
  fs.writeFileSync(path.join(ROOT, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`)
  fs.writeFileSync(path.join(ROOT, IMPORTANT_BASELINE), `${JSON.stringify(importantCounts(manifest), null, 2)}\n`)
  if (!fs.existsSync(path.join(ROOT, CHANGED_BASELINE))) {
    fs.mkdirSync(path.dirname(path.join(ROOT, CHANGED_BASELINE)), { recursive: true })
    fs.writeFileSync(path.join(ROOT, CHANGED_BASELINE), `${JSON.stringify({ capturedAt: new Date().toISOString(), files: gitChangedFiles() }, null, 2)}\n`)
  }
  const per = {}
  for (const r of manifest.ranges) per[r.owner] = (per[r.owner] ?? 0) + 1
  console.log(`[style-ownership] 分片 ${manifest.ranges.length} 个, 行 ${plan.totalLines}, 分布 ${JSON.stringify(per)}`)
  console.log(`[style-ownership] sharedRules ${manifest.sharedRules.length} 条, F3① ${JSON.stringify(checkFrozenEquivalence(manifest))}`)
}

// ---- F1–F5 ----

function globToRegExp(glob) {
  return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}$`)
}

function loadModules() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, MODULES_JSON), 'utf8'))
}

function checkF1(batch, errors) {
  const data = loadModules()
  const allow = new Set()
  const globs = []
  for (const module of data.modules) {
    const inBatch = batch == null || data.batches.find((b) => b.id === batch)?.modules.includes(module.id)
    if (!inBatch) continue
    for (const f of module.files ?? []) allow.add(f)
    for (const g of [...(module.writeSetCss ?? []), ...(module.createsCss ?? [])]) globs.push(globToRegExp(g))
  }
  const known = fs.existsSync(path.join(ROOT, CHANGED_BASELINE))
    ? new Set(JSON.parse(fs.readFileSync(path.join(ROOT, CHANGED_BASELINE), 'utf8')).files)
    : new Set()
  for (const file of gitChangedFiles()) {
    if (!isProductPath(file) || known.has(file)) continue
    if (allow.has(file) || globs.some((re) => re.test(file))) continue
    errors.push(`foreign-file:${file}`)
  }
}

function checkF2(errors) {
  const data = loadModules()
  const manifest = readManifest(ROOT)
  for (const range of manifest.ranges) {
    const file = `${STYLES_DIR}/${range.file}`
    const owners = data.modules.filter((m) => (m.writeSetCss ?? []).some((g) => globToRegExp(g).test(file)))
    if (owners.length !== 1) errors.push(`${owners.length === 0 ? 'unowned-css' : 'duplicate-css-owner'}:${file}`)
    else if (owners[0].id !== range.owner) errors.push(`owner-mismatch:${file} manifest=${range.owner} module=${owners[0].id}`)
  }
  // 生成物不得被任何模块手改；m00 是生成链所有者（style.css 在其 files 里），豁免
  for (const module of data.modules) {
    if (module.id === 'm00') continue
    for (const generated of GENERATED) {
      if ((module.files ?? []).includes(generated) || (module.writeSetCss ?? []).some((g) => globToRegExp(g).test(generated))) {
        errors.push(`generated-file-edited:${generated} (owner=${module.id})`)
      }
    }
  }
}

function checkF4(errors) {
  const manifest = readManifest(ROOT)
  const registered = new Set((manifest.sharedRules ?? []).map((r) => r.rule))
  for (const dup of findDuplicatedRules(manifest)) {
    if (!registered.has(dup.selector)) errors.push(`duplicated-shared-rule:${dup.selector}`)
  }
}

function checkF5(errors) {
  if (!fs.existsSync(path.join(ROOT, IMPORTANT_BASELINE))) return errors.push(`important-baseline-missing:${IMPORTANT_BASELINE}`)
  const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, IMPORTANT_BASELINE), 'utf8'))
  const current = importantCounts(readManifest(ROOT))
  for (const [file, counts] of Object.entries(current)) {
    const old = baseline[file] ?? { total: 0, bySelector: {} }
    if (counts.total > old.total) errors.push(`important-count-increased:${file} ${old.total}→${counts.total}`)
    for (const [sel, n] of Object.entries(counts.bySelector)) {
      if (n > (old.bySelector[sel] ?? 0)) errors.push(`important-count-increased:${file} "${sel}" ${old.bySelector[sel] ?? 0}→${n}`)
    }
  }
}

function checkAll(batch, migration) {
  const errors = []
  checkF1(batch, errors)
  checkF2(errors)
  const fresh = checkFreshness(ROOT)
  if (!fresh.ok) errors.push(fresh.message)
  const manifest = readManifest(ROOT)
  // F3① 只在迁移期跑：迁移后各模块开始改自己的分片，concat 必然不再等于冻结件
  if (migration) {
    const equivalence = checkFrozenEquivalence(manifest, ROOT)
    if (!equivalence.ok) errors.push(equivalence.message)
  }
  checkF4(errors)
  checkF5(errors)
  return errors
}

const arg = process.argv[2]
try {
  if (arg === '--emit') {
    emit()
  } else if (arg === '--plan') {
    const frozen = fs.readFileSync(path.join(ROOT, FROZEN), 'utf8')
    const plan = planRanges(frozen)
    for (const r of plan.ranges) console.log(`${r.owner}\t${r.file}\t${r.start}-${r.end}\t${r.end - r.start + 1}`)
    console.log(`# ${plan.ranges.length} slices, ${plan.totalLines} lines`)
  } else {
    const batchArg = process.argv.indexOf('--batch')
    const batch = batchArg > 0 ? Number(process.argv[batchArg + 1]) : null
    const migration = process.argv.includes('--migration')
    const errors = checkAll(batch, migration)
    if (errors.length === 0) console.log(`[style-ownership] F1–F5 全部通过${migration ? '（含 F3① 迁移等价）' : ''}${batch == null ? '' : ` (batch ${batch})`}`)
    else for (const error of errors.slice(0, 50)) console.log(`FAIL ${error}`)
    process.exit(errors.length === 0 ? 0 : 1)
  }
} catch (error) {
  console.error(`[style-ownership] ${error.message}`)
  process.exit(1)
}
