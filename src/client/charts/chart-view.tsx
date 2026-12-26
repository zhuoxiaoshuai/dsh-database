import React from 'react'
import type { Result } from '../../shared/workbench.ts'
import { buildChartGeometry, numericColumnIndexes, type ChartKind } from './chart-geometry.ts'
import { ChartSvg } from './chart-svg.tsx'
import { buildReportHtml, reportFileName } from './report-html.ts'
import { downloadBlob } from '../workspace/parts/feedback/download.ts'

const CHART_WIDTH = 720
const CHART_HEIGHT = 320

const CHART_KINDS: { value: ChartKind; label: string }[] = [
  { value: 'line', label: '折线' },
  { value: 'bar', label: '柱状' },
  { value: 'pie', label: '饼图' },
]

const ROOT_STYLE: React.CSSProperties = { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }
const TOOLBAR_STYLE: React.CSSProperties = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12,
  padding: '8px 12px', borderBottom: '1px solid var(--db-line)', color: 'var(--db-text)', fontSize: 12,
}
const FIELD_STYLE: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6 }
const SELECT_STYLE: React.CSSProperties = {
  height: 24, padding: '0 6px', border: '1px solid var(--db-line)',
  background: 'transparent', color: 'var(--db-text)', fontSize: 12,
}
const CHIP_LIST_STYLE: React.CSSProperties = { display: 'inline-flex', flexWrap: 'wrap', gap: 6 }
const BODY_STYLE: React.CSSProperties = { flex: 1, minHeight: 0, overflow: 'auto', padding: '8px 12px' }
const EMPTY_STYLE: React.CSSProperties = { margin: 0, padding: '24px 0', color: 'var(--db-muted)', fontSize: 12 }
const EXPORT_STYLE: React.CSSProperties = {
  marginLeft: 'auto', height: 24, padding: '0 10px', border: '1px solid var(--db-line)',
  background: 'transparent', color: 'var(--db-text)', fontSize: 12, cursor: 'pointer',
}

function chipStyle(active: boolean): React.CSSProperties {
  return {
    height: 24, padding: '0 8px', fontSize: 12, cursor: 'pointer',
    border: '1px solid var(--db-line)',
    background: active ? 'var(--db-accent)' : 'transparent',
    color: active ? 'var(--db-panel)' : 'var(--db-text)',
  }
}

/** 结果区「图表」页签：类型/列选择 + SVG 图表 + 离线报告导出。 */
export function ChartView({ result }: { result: Result }): React.ReactElement {
  const [kind, setKind] = React.useState<ChartKind>('line')
  const [xIndex, setXIndex] = React.useState(0)
  const [yIndexes, setYIndexes] = React.useState<number[]>([])
  const [showLegend, setShowLegend] = React.useState(true)
  const numericIndexes = React.useMemo(() => numericColumnIndexes(result.columns, result.rows), [result])

  // 结果切换后旧选择可能失效：渲染期过滤，避免用越界索引构造几何。
  const effectiveX = xIndex < result.columns.length ? xIndex : 0
  const validY = yIndexes.filter(index => numericIndexes.includes(index))
  const activeY = validY.length ? validY : numericIndexes.slice(0, 1)
  // 饼图只能映射一个 Y 系列。
  const chartY = kind === 'pie' ? activeY.slice(0, 1) : activeY
  const yKey = chartY.join(',')

  const geometry = React.useMemo(() => buildChartGeometry({
    kind,
    columns: result.columns,
    rows: result.rows,
    x: effectiveX,
    y: chartY,
    width: CHART_WIDTH,
    height: CHART_HEIGHT,
  }), [kind, result, effectiveX, yKey])

  const toggleY = (index: number): void => {
    setYIndexes(current => {
      const valid = current.filter(item => numericIndexes.includes(item))
      const base = valid.length ? valid : numericIndexes.slice(0, 1)
      if (kind === 'pie') return [index]
      return base.includes(index)
        ? (base.length > 1 ? base.filter(item => item !== index) : base)
        : [...base, index].sort((left, right) => left - right)
    })
  }

  const exportReport = (): void => {
    // 结果可能包含敏感数据，导出前必须经过用户确认。
    if (typeof window !== 'undefined' && !window.confirm('报告包含查询结果，是否继续？')) return
    const generatedAt = new Date()
    const html = buildReportHtml({ result, chart: { kind, x: effectiveX, y: chartY }, generatedAt })
    downloadBlob(html, reportFileName(generatedAt), 'text/html;charset=utf-8')
  }

  const noRows = result.rows.length === 0 || result.columns.length === 0
  const noNumeric = numericIndexes.length === 0
  return <div style={ROOT_STYLE}>
    <div style={TOOLBAR_STYLE}>
      <label style={FIELD_STYLE}>图表类型
        <select style={SELECT_STYLE} value={kind} aria-label="图表类型"
          onChange={event => setKind(event.target.value as ChartKind)}>
          {CHART_KINDS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </label>
      <label style={FIELD_STYLE}>X 列
        <select style={SELECT_STYLE} value={effectiveX} aria-label="X 列"
          onChange={event => setXIndex(Number(event.target.value))}>
          {result.columns.map((column, index) => <option key={index} value={index}>{column}</option>)}
        </select>
      </label>
      {!noNumeric && <span style={FIELD_STYLE}>Y 列
        <span style={CHIP_LIST_STYLE}>
          {numericIndexes.map(index => {
            const active = chartY.includes(index)
            return <button key={index} type="button" title={result.columns[index]}
              aria-pressed={active} style={chipStyle(active)} onClick={() => toggleY(index)}>
              {result.columns[index]}
            </button>
          })}
        </span>
      </span>}
      <label style={FIELD_STYLE}>
        <input type="checkbox" checked={showLegend} onChange={event => setShowLegend(event.target.checked)} />
        显示图例
      </label>
      <button type="button" style={EXPORT_STYLE} disabled={noRows} onClick={exportReport}>导出报告</button>
    </div>
    <div style={BODY_STYLE}>
      {noRows
        ? <p style={EMPTY_STYLE}>当前结果没有可展示的数据。</p>
        : noNumeric
          ? <p style={EMPTY_STYLE}>当前结果没有可绘制的数值列。</p>
          : <ChartSvg geometry={geometry} width={CHART_WIDTH} height={CHART_HEIGHT} showLegend={showLegend} />}
    </div>
  </div>
}
