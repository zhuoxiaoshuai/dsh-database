import React from 'react'
import {
  arcPath,
  CHART_PIE_OPACITY,
  CHART_SERIES_DASH,
  CHART_SERIES_OPACITY,
  type ChartBar,
  type ChartGeometry,
  type ChartPoint,
} from './chart-geometry.ts'

export type ChartSvgProps = {
  geometry: ChartGeometry
  /** viewBox 逻辑宽度。 */
  width: number
  /** viewBox 逻辑高度。 */
  height: number
  showLegend?: boolean
}

/** 多系列：同一 accent 色相用透明度 + 虚线型区分，不引入新颜色。 */
const SERIES_OPACITY = CHART_SERIES_OPACITY
const SERIES_DASH = CHART_SERIES_DASH
/** 饼图：accent 的透明度阶梯。 */
const PIE_OPACITY = CHART_PIE_OPACITY

function seriesOpacity(index: number): number {
  return SERIES_OPACITY[index % SERIES_OPACITY.length]
}

function seriesDash(index: number): string | undefined {
  return SERIES_DASH[index % SERIES_DASH.length] || undefined
}

function pieOpacity(index: number): number {
  return PIE_OPACITY[index % PIE_OPACITY.length]
}

function linePath(points: ChartPoint[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ')
}

function pointTitle(point: ChartPoint): string {
  return `${point.fullLabel} · ${point.seriesName}: ${point.value}`
}

function swatch(index: number, pie: boolean): React.ReactElement {
  if (pie) {
    return <span aria-hidden="true" style={{ width: 10, height: 10, background: 'var(--db-accent)', opacity: pieOpacity(index), display: 'inline-block' }} />
  }
  return <svg width={16} height={4} aria-hidden="true" style={{ display: 'inline-block' }}>
    <line x1={0} y1={2} x2={16} y2={2} stroke="var(--db-accent)" strokeWidth={2}
      strokeOpacity={seriesOpacity(index)} strokeDasharray={seriesDash(index)} />
  </svg>
}

export function ChartSvg({ geometry, width, height, showLegend = true }: ChartSvgProps): React.ReactElement {
  const { plot, ticks, categories } = geometry
  const pie = geometry.kind === 'pie'
  const cx = plot.x + plot.width / 2
  const cy = plot.y + plot.height / 2
  const radius = Math.max(0, Math.min(plot.width, plot.height) / 2 - 4)
  const seriesIndexes = Array.from(new Set([
    ...geometry.points.map(point => point.seriesIndex),
    ...geometry.bars.map(bar => bar.seriesIndex),
  ]))
  return <div>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="结果图表"
      style={{ width: '100%', height: 'auto', display: 'block' }}>
      {geometry.empty && <text x={width / 2} y={height / 2} textAnchor="middle" fill="var(--db-muted)" fontSize={12}>暂无可绘制的数值数据</text>}
      {!geometry.empty && pie && <g>
        {geometry.slices.map(slice => <path key={slice.seriesIndex} d={arcPath(slice, cx, cy, radius)}
          fill="var(--db-accent)" fillOpacity={pieOpacity(slice.seriesIndex)}
          stroke="var(--db-panel)" strokeWidth={1}>
          <title>{`${slice.fullLabel}: ${slice.value}`}</title>
        </path>)}
      </g>}
      {!geometry.empty && !pie && <g>
        {ticks.map(tick => <g key={tick.value}>
          <line x1={plot.x} y1={tick.y} x2={plot.x + plot.width} y2={tick.y}
            stroke="var(--db-line)" strokeOpacity={tick.value === 0 ? 0.9 : 0.45} strokeDasharray="3 4" />
          <text x={plot.x - 6} y={tick.y + 4} textAnchor="end" fontSize={11} fill="var(--db-muted)">{tick.label}</text>
        </g>)}
        <line x1={plot.x} y1={plot.y} x2={plot.x} y2={plot.y + plot.height} stroke="var(--db-line)" />
        <line x1={plot.x} y1={plot.y + plot.height} x2={plot.x + plot.width} y2={plot.y + plot.height} stroke="var(--db-line)" />
        {categories.map((category, index) => <text key={index} x={category.x} y={plot.y + plot.height + 16}
          textAnchor="middle" fontSize={11} fill="var(--db-muted)">
          {category.label}
          <title>{category.fullLabel}</title>
        </text>)}
        {geometry.kind === 'line' && seriesIndexes.map(seriesIndex => {
          const points = geometry.points.filter(point => point.seriesIndex === seriesIndex)
          return <g key={seriesIndex}>
            <path d={linePath(points)} fill="none" stroke="var(--db-accent)"
              strokeOpacity={seriesOpacity(seriesIndex)} strokeDasharray={seriesDash(seriesIndex)}
              strokeWidth={2} strokeLinejoin="round" />
            {points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={2.5}
              fill="var(--db-accent)" fillOpacity={seriesOpacity(seriesIndex)}>
              <title>{pointTitle(point)}</title>
            </circle>)}
          </g>
        })}
        {geometry.kind === 'bar' && geometry.bars.map((bar: ChartBar, index) => <rect key={index}
          x={bar.x} y={bar.y} width={bar.width} height={bar.height}
          fill="var(--db-accent)" fillOpacity={seriesOpacity(bar.seriesIndex)}>
          <title>{pointTitle(bar)}</title>
        </rect>)}
      </g>}
    </svg>
    {showLegend && geometry.legend.length > 0 && <ul style={{
      display: 'flex', flexWrap: 'wrap', gap: '4px 14px', listStyle: 'none',
      margin: 0, padding: '6px 8px 0', fontSize: 12, color: 'var(--db-text)',
    }}>
      {geometry.legend.map(item => <li key={`${item.seriesIndex}-${item.name}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {swatch(item.seriesIndex, pie)}
        <span>{item.name}</span>
      </li>)}
    </ul>}
  </div>
}
