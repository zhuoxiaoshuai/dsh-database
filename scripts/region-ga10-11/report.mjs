/**
 * 写出 GA-xx.json 与 GA-xx.md 卡片。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { REGIONS_ROOT } from './lib.mjs'

const DIM_NAMES = { layout: '布局', color: '颜色', function: '功能', interaction: '交互' }
const DIM_ORDER = ['layout', 'color', 'function', 'interaction']

function cellText(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function tableFor(items, region) {
  const head = '| ID | 项 | 设计值 | 设计依据 | 实测值 | 差值 | 结论 | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- |'
  const rows = items.map(entry => {
    const design = entry.design?.value ?? entry.design
    const source = entry.design?.source ?? '—'
    const evidence = entry.evidence ? `[png](${region}/${entry.evidence.split('/').pop()})` : '—'
    return `| ${entry.id} | ${entry.item} | ${cellText(design)} | ${source} | ${cellText(entry.measured)} | ${cellText(entry.diff)} | ${entry.verdict} | ${evidence} |`
  })
  return [head, ...rows].join('\n')
}

function markdown(result) {
  const lines = [
    `# ${result.region} ${result.title}`,
    '',
    `- 区域结论：**${result.regionVerdict}**`,
    `- 视口：${result.viewports.join(' / ')}（DPI 1）`,
    `- 主题：${result.themes.join(' / ')}`,
    `- 入口：\`${result.entry}\``,
    '',
    '> 判定口径：四维独立判定，任一维红即整区 FAIL；不允许维度间抵扣。',
    '',
  ]
  for (const dim of DIM_ORDER) {
    const dimension = result.dimensions[dim]
    lines.push(`## ${DIM_NAMES[dim]}（${dimension.verdict}）`, '', tableFor(dimension.items, result.region), '')
  }
  const reds = DIM_ORDER.flatMap(dim => result.dimensions[dim].items.filter(entry => entry.verdict === 'FAIL').map(entry => ({ dim, entry })))
  if (reds.length) {
    lines.push('## 红项明细', '')
    for (const { dim, entry } of reds) {
      lines.push(`### ${entry.id} ${entry.item}（${DIM_NAMES[dim]}）`, '')
      lines.push(`- 设计：${cellText(entry.design?.value ?? entry.design)}；依据 ${entry.design?.source ?? '—'}`)
      lines.push(`- 实测：${cellText(entry.measured)}`)
      lines.push(`- 差值：${cellText(entry.diff)}`)
      if (entry.note) lines.push(`- 说明：${entry.note}`)
      if (entry.evidence) lines.push(`- 证据：\`${entry.evidence}\``)
      lines.push('')
    }
  }
  const notes = DIM_ORDER.flatMap(dim => result.dimensions[dim].items.filter(entry => entry.note && entry.verdict === 'PASS').map(entry => `- ${entry.id} ${entry.item}：${entry.note}`))
  if (notes.length) lines.push('## 备注（PASS 但需知悉）', '', ...notes, '')
  lines.push('## 证据清单', '', ...result.evidence.map(path => `- \`${path}\``), '')
  return lines.join('\n')
}

export async function writeRegionReport(result) {
  await mkdir(REGIONS_ROOT, { recursive: true })
  const { raw, ...payload } = result
  await writeFile(resolve(REGIONS_ROOT, `${result.region}.json`), `${JSON.stringify(payload, null, 2)}\n`)
  await writeFile(resolve(REGIONS_ROOT, `${result.region}.md`), `${markdown(result)}\n`)
}
