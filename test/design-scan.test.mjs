/**
 * 两条静态门禁：裸 hex 与第四套前缀。
 *
 * 1. 裸 hex：`src/client/**` 里出现 `#xxxxxx` 即违规。白名单只四类——
 *    调色板定义层（`theme-tokens.ts`）、图标内联 SVG（`fill` / `stroke` / `stop-color` 同行）、
 *    `charts/report-html.ts` 的独立导出文档（导出 HTML 自带 `:root` 成组定义，不吃宿主变量）、
 *    `vendor/`。注释里的 hex 不计（先剥注释再扫）。
 * 2. 第四套前缀：`--dpk-*` 必须 0 命中（那是 kit 作用域，本仓引用到就是解析为空）；
 *    `--db-*` 必须能追到 `theme-tokens.ts` 或 `style.css` 的几何块。
 *
 * 两条都按「基线 + 只报新增」：基线消失只提示，不算失败。
 * 重生成基线：`UPDATE_DESIGN_SNAPSHOT=1 node --experimental-strip-types --test test/design-scan.test.mjs`
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PALETTE_FILE,
  collectDbTokens,
  compareWithBaseline,
  hasRepoFile,
  listClientSources,
  readJson,
  readRepoFile,
  stripComments,
  writeJson,
} from './design/scan-utils.mjs'
import { TABLE_REVISION } from '../src/client/design/tier-table.ts'

const BASELINE = 'test/design/scan.baseline.json'
const UPDATE = process.env.UPDATE_DESIGN_SNAPSHOT === '1'

const HEX = /#[0-9a-fA-F]{3,8}\b/g
const DPK = /--dpk-[a-z0-9-]*/gi
const DB_TOKEN = /--db-[a-z0-9-]+/g

/** 导出文档：`report-html.ts` 生成的独立 HTML 不能依赖宿主变量，`:root` 那一组是它的自留地。 */
const REPORT_FILE = 'src/client/charts/report-html.ts'

/**
 * hex 白名单（只这四类）：
 * ① 调色板定义层——整文件；
 * ② 图标内联 SVG——同一行带 `fill` / `stroke` / `stop-color` 属性或声明；
 * ③ `charts/report-html.ts` 的 `:root{…}` 成组定义行；
 * ④ `vendor/`——第三方产物，不归本仓门禁管。
 */
function hexAllowed(file, lineText) {
  if (file === PALETTE_FILE) return true
  if (/(fill|stroke|stop-color)\s*[=:]/.test(lineText)) return true
  if (file === REPORT_FILE && /:root\s*\{/.test(lineText)) return true
  if (file.startsWith('vendor/') || file.includes('/vendor/')) return true
  return false
}

function collectHex(files) {
  const records = []
  for (const file of files) {
    const lines = stripComments(readRepoFile(file)).split('\n')
    for (const [offset, line] of lines.entries()) {
      if (hexAllowed(file, line)) continue
      for (const match of line.matchAll(HEX)) {
        records.push(`${file}:${offset + 1}:hex:${match[0]}`)
      }
    }
  }
  return records
}

function collectDpk(files) {
  const records = []
  for (const file of files) {
    const lines = stripComments(readRepoFile(file)).split('\n')
    for (const [offset, line] of lines.entries()) {
      for (const match of line.matchAll(DPK)) records.push(`${file}:${offset + 1}:dpk:${match[0]}`)
    }
  }
  return records
}

/** `--db-*` 的声明与引用都要能追到 token 层（`--db-*:` 声明也算一处用法）。 */
function collectUntraceableTokens(files, tokens) {
  const records = []
  for (const file of files) {
    const lines = stripComments(readRepoFile(file)).split('\n')
    for (const [offset, line] of lines.entries()) {
      for (const match of line.matchAll(DB_TOKEN)) {
        if (tokens.has(match[0])) continue
        records.push(`${file}:${offset + 1}:db:${match[0]}`)
      }
    }
  }
  return records
}

function ratchet(kind, current) {
  if (UPDATE) {
    const baseline = hasRepoFile(BASELINE)
      ? readJson(BASELINE)
      : { revision: TABLE_REVISION, hex: [], dpk: [], db: [] }
    writeJson(BASELINE, { ...baseline, revision: TABLE_REVISION, [kind]: current })
  }
  assert.ok(hasRepoFile(BASELINE), `缺少基线 ${BASELINE}`)
  const { added, resolved } = compareWithBaseline(current, readJson(BASELINE)[kind] ?? [])
  if (resolved.length > 0) {
    console.log(`[design] ${resolved.length} 条 ${kind} 基线已清，可从 ${BASELINE} 清理（不算失败）：\n${resolved.join('\n')}`)
  }
  return added
}

test('裸 hex：只允许调色板定义层、内联 SVG、导出文档 :root 与 vendor', () => {
  const added = ratchet('hex', collectHex(listClientSources({ withStyles: true })))
  assert.deepEqual(
    added,
    [],
    `新增 ${added.length} 条裸 hex（颜色一律写宿主 alias 或 --db-* 变量，禁自造色值）：\n${added.join('\n')}`,
  )
})

test('第四套前缀：--dpk-* 必须 0 命中', () => {
  const added = ratchet('dpk', collectDpk(listClientSources({ withStyles: true })))
  assert.deepEqual(added, [], `--dpk-* 是 kit 作用域，本仓引用会解析为空：\n${added.join('\n')}`)
})

test('--db-* 必须能追到 theme-tokens.ts 或 style.css 几何块', () => {
  const { all } = collectDbTokens()
  const added = ratchet('db', collectUntraceableTokens(listClientSources({ withStyles: true }), all))
  assert.deepEqual(
    added,
    [],
    `新增 ${added.length} 条追不到定义层的 --db-*（token 层一仓只留一处定义）：\n${added.join('\n')}`,
  )
})
