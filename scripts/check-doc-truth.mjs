// 文档真值门禁：README 不复述易飘的版本号；行数与批量上限必须与代码一致。
// 只断言「代码已有单一来源」的项；DDL 步数/审批时长目前仍是字面常量，未纳入本门禁。
// evaluateReadmes 单独导出，供 test/doc-truth-gate.test.mjs 用合成文本验证门禁能红能绿。
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const lineOf = (text, index) => text.slice(0, index).split('\n').length

/** 禁止项：README 不得复述某个具体版本，安装文件一律用占位符、下载一律用 latest。 */
const FORBIDDEN = [
  { label: '安装包文件名写死了具体版本，应改用 <版本>/<version> 占位', regex: /dsh-database-\d[\w.\-]*\.tgz/g },
  { label: '下载链接写死了具体版本，应改用 releases/latest', regex: /releases\/download\/v\d[\w.\-]*\//g },
  { label: '正文写死了 package.json 的具体版本', regex: /声明 `alpha\.\d[\w.\-]*`/g },
  { label: '正文写死了 package.json 的具体版本', regex: /declares `alpha\.\d[\w.\-]*`/g },
]

function rulesFor(language, limits) {
  const MiB = limits.QUERY_RESULT_BUDGET_BYTES / (1024 * 1024)
  const rowLimit = String(limits.DEFAULT_QUERY_ROW_LIMIT)
  const statementLimit = String(limits.AI_EXECUTE_MAX_STATEMENTS)
  if (language === 'zh') return [
    { label: '默认返回行数', regex: /默认返回 (\d+) 行/g, value: match => match[1], expected: rowLimit },
    { label: '单页行数上限', regex: /上限是 (\d+) 行或 (\d+) MiB/g, value: match => `${match[1]}/${match[2]}`, expected: `${rowLimit}/${MiB}` },
    { label: 'AI 单语句行数', regex: /每条最多 (\d+) 行/g, value: match => match[1], expected: rowLimit },
    { label: 'AI 语句条数', regex: /最多执行 (\d+) 条语句/g, value: match => match[1], expected: statementLimit },
  ]
  return [
    { label: '默认返回行数', regex: /(\d+) rows by default/g, value: match => match[1], expected: rowLimit },
    { label: '单页行数上限', regex: /cap of (\d+) rows or (\d+) MiB/g, value: match => `${match[1]}/${match[2]}`, expected: `${rowLimit}/${MiB}` },
    { label: 'AI 单语句行数', regex: /(\d+) rows each/g, value: match => match[1], expected: rowLimit },
    { label: 'AI 语句条数', regex: /runs up to (\d+) statements/g, value: match => match[1], expected: statementLimit },
  ]
}

/** @param {{name: string, text: string, language: 'zh'|'en'}[]} entries */
export function evaluateReadmes(entries, limits) {
  const failures = []
  let assertions = 0
  for (const entry of entries) {
    const { name: file, text } = entry
    if (!text.includes('docs/能力矩阵.md')) failures.push(`${file} 缺少 docs/能力矩阵.md 链接；能力与限额应以矩阵为准`)

    for (const rule of FORBIDDEN) {
      for (const match of text.matchAll(rule.regex)) {
        failures.push(`${file}:${lineOf(text, match.index ?? 0)} ${rule.label}（现为 ${match[0]}）`)
      }
    }

    for (const rule of rulesFor(entry.language, limits)) {
      const matches = [...text.matchAll(rule.regex)]
      if (!matches.length) {
        failures.push(`${file} 未找到「${rule.label}」的表述；文档删改后请同步更新 scripts/check-doc-truth.mjs`)
        continue
      }
      for (const match of matches) {
        assertions += 1
        const actual = rule.value(match)
        if (actual !== rule.expected) failures.push(`${file}:${lineOf(text, match.index ?? 0)} ${rule.label} 写的是 ${actual}，代码是 ${rule.expected}`)
      }
    }
  }
  return { failures, assertions }
}

const invokedDirectly = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const limits = await import('../src/shared/limits.mjs')
  const entries = [
    { name: 'README.zh.md', text: readFileSync(join(ROOT, 'README.zh.md'), 'utf8'), language: 'zh' },
    { name: 'README.md', text: readFileSync(join(ROOT, 'README.md'), 'utf8'), language: 'en' },
  ]
  const { failures, assertions } = evaluateReadmes(entries, limits)
  if (failures.length) {
    console.error('文档真值检查失败：')
    for (const message of failures) console.error(`- ${message}`)
    process.exitCode = 1
  } else {
    console.log(`文档真值检查通过（${assertions} 条等同断言、${entries.length} 个 README）。`)
  }
}
