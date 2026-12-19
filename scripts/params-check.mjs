#!/usr/bin/env node
/**
 * 设计稿冻结校验（PLAN §225 四项校验里的「哈希一致」一项，最小可用版）。
 *
 * 读 `params/frozen.json` → 逐份重算 sha256：
 *   一致 → 每份打印一行 ok，exit 0；
 *   不一致 → exit 1，并打印「哪份稿变了 / 期望值 / 实际值 / 文档里引用它的位置（文件 + 出现次数）」。
 *
 * 刻意不提供自动回填开关：稿子变了就该红，必须由人重取受影响参数后手动改 frozen.json
 * （自动更新等于给自己发免责声明，见 PLAN RD-1）。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const FROZEN = path.join(ROOT, '.trae/documents/ui-verification/stage-c/params/frozen.json')
const REF_ROOT = path.join(ROOT, '.trae/documents/ui-verification')
const MD_SUFFIX = '.md'
const MAX_REF_FILES = 20

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase()
/** 与 frozen.json 的 lineCounting 口径一致：lines = LF 个数。 */
const countLines = (file) => (fs.readFileSync(file, 'utf8').match(/\n/g) ?? []).length

function collectMarkdown(dir) {
  const found = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...collectMarkdown(full))
    else if (entry.name.endsWith(MD_SUFFIX)) found.push(full)
  }
  return found
}

/**
 * 引用统计：先数完整文件名，再从文本里剔除文件名后数缩写。
 * 缩写是文件名的子串（main-v2 ⊂ ui-redesign-main-v2.html），不剔除会把一次引用数成两次。
 */
function countRefs(doc, files) {
  const base = path.basename(doc.file)
  const refs = []
  for (const file of files) {
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const nameHits = text.split(base).length - 1
    const idHits = text.split(base).join('\u0000').split(doc.id).length - 1
    const total = nameHits + idHits
    if (total > 0) refs.push({ file: path.relative(REF_ROOT, file).split(path.sep).join('/'), count: total })
  }
  return refs.sort((left, right) => right.count - left.count || left.file.localeCompare(right.file))
}

function main() {
  let frozen
  try {
    frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8'))
  } catch (error) {
    console.error(`无法读取 ${path.relative(ROOT, FROZEN)}：${error.message}`)
    return 1
  }
  const docs = frozen.docs ?? []
  if (docs.length === 0) {
    console.error('frozen.json 里没有 docs 条目，冻结台账是空的')
    return 1
  }

  const changed = []
  for (const doc of docs) {
    const full = path.join(ROOT, doc.file)
    if (!fs.existsSync(full)) {
      changed.push({ doc, actual: '(文件不存在)', actualLines: null })
      continue
    }
    const actual = sha256(full)
    if (actual !== doc.sha256) changed.push({ doc, actual, actualLines: countLines(full) })
  }

  if (changed.length === 0) {
    for (const doc of docs) console.log(`ok  ${doc.id}  ${doc.sha256}  ${doc.lines} 行  ${doc.file}`)
    return 0
  }

  const files = collectMarkdown(REF_ROOT)
  for (const { doc, actual, actualLines } of changed) {
    console.error(`✗ ${doc.id} 已变更：${doc.file}`)
    console.error(`  期望 sha256：${doc.sha256}（${doc.lines} 行）`)
    console.error(`  实际 sha256：${actual}${actualLines === null ? '' : `（${actualLines} 行）`}`)
    const refs = countRefs(doc, files)
    if (refs.length === 0) {
      console.error('  引用位置：.trae/documents/ui-verification 下没有 .md 引用该稿')
      continue
    }
    const total = refs.reduce((sum, item) => sum + item.count, 0)
    console.error(`  引用位置（${refs.length} 个文件 / 共 ${total} 次）：`)
    for (const ref of refs.slice(0, MAX_REF_FILES)) console.error(`    - ${ref.file} × ${ref.count}`)
    if (refs.length > MAX_REF_FILES) console.error(`    - …另有 ${refs.length - MAX_REF_FILES} 个文件`)
  }
  console.error(`\n${changed.length}/${docs.length} 份稿与冻结台账不一致：先重取受影响参数，再手动更新 ` +
    `${path.relative(ROOT, FROZEN)}，然后重跑 npm run params:check。`)
  return 1
}

process.exitCode = main()
