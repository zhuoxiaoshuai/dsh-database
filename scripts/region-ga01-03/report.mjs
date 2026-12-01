/**
 * 区域结果记录与报告输出：四维矩阵、逐项 verdict、Markdown 卡片。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export function createRecorder({ region, title, entry, viewports, themes }) {
  const dimensions = {
    layout: { verdict: 'N/A', items: [] },
    color: { verdict: 'N/A', items: [] },
    function: { verdict: 'N/A', items: [] },
    interaction: { verdict: 'N/A', items: [] },
  }
  const add = (dimension, item) => {
    dimensions[dimension].items.push({
      id: item.id,
      item: item.item,
      design: { value: item.designValue, source: item.designSource },
      measured: item.measured,
      diff: item.diff === undefined ? null : item.diff,
      verdict: item.verdict,
      evidence: item.evidence || '',
    })
  }
  /** 整维不适用（例如宿主域），保留理由，不写 PASS。 */
  const notApplicable = (dimension, reason) => {
    dimensions[dimension].verdict = 'N/A'
    dimensions[dimension].note = reason
  }
  const result = () => {
    for (const dimension of Object.values(dimensions)) {
      if (!dimension.items.length) continue
      // 同一检查项会在多个 视口×主题 下各记一条，输出前按 id 合并 measured，避免卡片重复行。
      dimension.items = mergeItems(dimension.items)
      const verdicts = dimension.items.map(item => item.verdict)
      dimension.verdict = verdicts.includes('FAIL') ? 'FAIL' : verdicts.some(item => item === 'PASS') ? 'PASS' : 'N/A'
    }
    const verdicts = Object.values(dimensions).map(dimension => dimension.verdict)
    // 零检查或全部 N/A 是未执行，不得汇总成 PASS；部分 N/A 不遮盖已经取得的 PASS/FAIL。
    const regionVerdict = verdicts.includes('FAIL') ? 'FAIL' : verdicts.includes('PASS') ? 'PASS' : 'N/A'
    return { region, title, viewports, themes, dimensions, regionVerdict, evidence: [], entry }
  }
  return { add, notApplicable, result, dimensions }
}

/** 区域独立入口：只有明确的 PASS 才退出 0，N/A 与 FAIL 都必须阻断。 */
export function regionExitCode(verdicts) {
  return verdicts.length > 0 && verdicts.every(verdict => verdict === 'PASS') ? 0 : 1
}

function mergeItems(items) {
  const order = []
  const merged = new Map()
  for (const item of items) {
    const existing = merged.get(item.id)
    if (!existing) {
      merged.set(item.id, { ...item, measured: { ...item.measured } })
      order.push(item.id)
      continue
    }
    existing.measured = { ...existing.measured, ...item.measured }
    if (item.verdict === 'FAIL' || existing.verdict === 'FAIL') existing.verdict = 'FAIL'
    else if (item.verdict === 'PASS' || existing.verdict === 'PASS') existing.verdict = 'PASS'
    if (typeof item.diff === 'number' && (existing.diff === null || item.diff > existing.diff)) existing.diff = item.diff
    if (!existing.evidence && item.evidence) existing.evidence = item.evidence
  }
  return order.map(id => merged.get(id))
}

/** 逐区 Markdown 卡片：四维分节，红项写明设计值/实测值/差值/证据。 */
export async function writeCard(file, report, evidence) {
  const lines = [`# ${report.region} ${report.title}`, '']
  lines.push(`- 结论：**${report.regionVerdict}**`)
  lines.push(`- 视口：${report.viewports.join(' / ')}；主题：${report.themes.join(' / ')}`)
  lines.push(`- 复跑：\`${report.entry}\``)
  lines.push('')
  const titles = { layout: '布局', color: '颜色', function: '功能', interaction: '交互' }
  for (const [dimension, label] of Object.entries(titles)) {
    const block = report.dimensions[dimension]
    lines.push(`## ${label}（${block.verdict}）`, '')
    if (block.note) lines.push(`> N/A 理由：${block.note}`, '')
    if (!block.items.length) { lines.push('- 无适用检查项', ''); continue }
    lines.push('| 编号 | 检查项 | 设计值（依据） | 实测 | 差值 | 判定 | 证据 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- |')
    for (const item of block.items) {
      const measured = Object.entries(item.measured).map(([key, value]) => `${key}=${format(value)}`).join('；')
      lines.push(`| ${item.id} | ${item.item} | ${format(item.design.value)}（${item.design.source}） | ${measured || '—'} | ${item.diff === null ? '—' : item.diff} | ${item.verdict} | ${item.evidence || '—'} |`)
    }
    lines.push('')
  }
  lines.push('## 证据', '')
  for (const file of evidence) lines.push(`- ${file}`)
  lines.push('')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, lines.join('\n'), 'utf8')
}

function format(value) {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'string') return value.replace(/\|/g, '\\|')
  return String(value)
}
