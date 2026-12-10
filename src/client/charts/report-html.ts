import {
  arcPath,
  buildChartGeometry,
  CHART_PIE_OPACITY,
  CHART_SERIES_DASH,
  CHART_SERIES_OPACITY,
  type ChartGeometry,
  type ChartKind,
  type ChartPoint,
} from './chart-geometry.ts'

/** 报告单元格：Result.rows 的兼容超集（Result 实际为 (string|null)[][]）。 */
export type ReportCell = string | number | null | undefined

export type ReportResult = {
  columns: readonly string[]
  rows: readonly (readonly ReportCell[])[]
}

export type ReportChartConfig = {
  kind: ChartKind
  x: number
  y: readonly number[]
}

export type ReportOptions = {
  result: ReportResult
  chart: ReportChartConfig
  generatedAt?: Date
  /** 最多写入报告的数据行数，默认 5000。 */
  maxRows?: number
}

const REPORT_WIDTH = 720
const REPORT_HEIGHT = 300
const REPORT_PADDING = 40
const DEFAULT_MAX_ROWS = 5000

const SERIES_OPACITY = CHART_SERIES_OPACITY
const SERIES_DASH = CHART_SERIES_DASH
const PIE_OPACITY = CHART_PIE_OPACITY

/** 所有进入 HTML 的文本（值、列名、标签）统一转义。 */
export function escapeHtml(value: ReportCell): string {
  const text = value === null || value === undefined ? '' : String(value)
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 带本地时间戳的报告文件名，避免连续导出互相覆盖。 */
export function reportFileName(generatedAt: Date): string {
  return `query-report-${generatedAt.getFullYear()}${pad(generatedAt.getMonth() + 1)}${pad(generatedAt.getDate())}-${pad(generatedAt.getHours())}${pad(generatedAt.getMinutes())}${pad(generatedAt.getSeconds())}.html`
}

function seriesOpacity(index: number): number {
  return SERIES_OPACITY[index % SERIES_OPACITY.length]
}

function seriesDash(index: number): string {
  return SERIES_DASH[index % SERIES_DASH.length]
}

function pieOpacity(index: number): number {
  return PIE_OPACITY[index % PIE_OPACITY.length]
}

function linePath(points: ChartPoint[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ')
}

function pointTitle(point: ChartPoint): string {
  return escapeHtml(`${point.fullLabel} · ${point.seriesName}: ${point.value}`)
}

/** 内联 SVG（字符串形式）：不依赖 DOM、不写 <script>、不引用外部资源。 */
function renderChartSvg(geometry: ChartGeometry): string {
  const width = REPORT_WIDTH
  const height = REPORT_HEIGHT
  const { plot, ticks, categories } = geometry
  const pie = geometry.kind === 'pie'
  const cx = plot.x + plot.width / 2
  const cy = plot.y + plot.height / 2
  const radius = Math.max(0, Math.min(plot.width, plot.height) / 2 - 4)
  const parts: string[] = [`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="结果图表" style="width:100%;height:auto;display:block">`]
  if (geometry.empty) {
    parts.push(`<text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="var(--db-muted)" font-size="12">暂无可绘制的数值数据</text>`)
  } else if (pie) {
    for (const slice of geometry.slices) {
      parts.push(`<path d="${arcPath(slice, cx, cy, radius)}" fill="var(--db-accent)" fill-opacity="${pieOpacity(slice.seriesIndex)}" stroke="var(--db-panel)" stroke-width="1"><title>${escapeHtml(`${slice.fullLabel}: ${slice.value}`)}</title></path>`)
    }
  } else {
    for (const tick of ticks) {
      parts.push(`<line x1="${plot.x}" y1="${tick.y}" x2="${plot.x + plot.width}" y2="${tick.y}" stroke="var(--db-line)" stroke-opacity="${tick.value === 0 ? 0.9 : 0.45}" stroke-dasharray="3 4" />`)
      parts.push(`<text x="${plot.x - 6}" y="${tick.y + 4}" text-anchor="end" font-size="11" fill="var(--db-muted)">${escapeHtml(tick.label)}</text>`)
    }
    parts.push(`<line x1="${plot.x}" y1="${plot.y}" x2="${plot.x}" y2="${plot.y + plot.height}" stroke="var(--db-line)" />`)
    parts.push(`<line x1="${plot.x}" y1="${plot.y + plot.height}" x2="${plot.x + plot.width}" y2="${plot.y + plot.height}" stroke="var(--db-line)" />`)
    for (const category of categories) {
      parts.push(`<text x="${category.x}" y="${plot.y + plot.height + 16}" text-anchor="middle" font-size="11" fill="var(--db-muted)">${escapeHtml(category.label)}<title>${escapeHtml(category.fullLabel)}</title></text>`)
    }
    if (geometry.kind === 'line') {
      const seriesIndexes = Array.from(new Set(geometry.points.map(point => point.seriesIndex)))
      for (const seriesIndex of seriesIndexes) {
        const points = geometry.points.filter(point => point.seriesIndex === seriesIndex)
        const dash = seriesDash(seriesIndex)
        parts.push(`<path d="${linePath(points)}" fill="none" stroke="var(--db-accent)" stroke-opacity="${seriesOpacity(seriesIndex)}"${dash ? ` stroke-dasharray="${dash}"` : ''} stroke-width="2" stroke-linejoin="round" />`)
        for (const point of points) {
          parts.push(`<circle cx="${point.x}" cy="${point.y}" r="2.5" fill="var(--db-accent)" fill-opacity="${seriesOpacity(seriesIndex)}"><title>${pointTitle(point)}</title></circle>`)
        }
      }
    } else {
      for (const bar of geometry.bars) {
        parts.push(`<rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" fill="var(--db-accent)" fill-opacity="${seriesOpacity(bar.seriesIndex)}"><title>${pointTitle(bar)}</title></rect>`)
      }
    }
  }
  parts.push('</svg>')
  return parts.join('')
}

function renderLegend(geometry: ChartGeometry): string {
  if (!geometry.legend.length) return ''
  const items = geometry.legend.map(item => {
    const opacity = geometry.kind === 'pie' ? pieOpacity(item.seriesIndex) : seriesOpacity(item.seriesIndex)
    return `<li><span class="swatch" style="opacity:${opacity}"></span>${escapeHtml(item.name)}</li>`
  })
  return `<ul class="legend">${items.join('')}</ul>`
}

function renderTable(columns: readonly string[], rows: readonly (readonly ReportCell[])[]): string {
  const head = columns.map(column => `<th>${escapeHtml(column)}</th>`).join('')
  const body = rows.map(row => `<tr>${columns.map((_, index) => `<td>${escapeHtml(row[index])}</td>`).join('')}</tr>`).join('')
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

const REPORT_CSS = `
:root{--db-accent:#4f7cff;--db-text:#1f2329;--db-muted:#646a73;--db-line:#e5e6eb;--db-panel:#ffffff}
*{box-sizing:border-box}
body{margin:0;padding:24px;background:var(--db-panel);color:var(--db-text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.6}
main{max-width:1080px;margin:0 auto}
h1{margin:0 0 8px;font-size:20px;font-weight:600}
.notice{margin:0 0 8px;padding:8px 12px;border:1px solid var(--db-line);border-radius:6px;color:var(--db-text)}
.meta{margin:0 0 16px;color:var(--db-muted);font-size:12px}
section{margin-bottom:20px}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;margin:8px 0 0;padding:0;list-style:none;font-size:12px;color:var(--db-text)}
.legend li{display:inline-flex;align-items:center;gap:6px}
.swatch{display:inline-block;width:10px;height:10px;background:var(--db-accent)}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{border:1px solid var(--db-line);padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}
th{background:var(--db-panel);font-weight:600;position:sticky;top:0}
`

/** 生成自包含离线 HTML 报告：内联 CSS/SVG/数据表，无脚本、无外链。 */
export function buildReportHtml(options: ReportOptions): string {
  const { result, chart } = options
  const generatedAt = options.generatedAt ?? new Date()
  const requestedRows = options.maxRows ?? DEFAULT_MAX_ROWS
  const maxRows = Number.isFinite(requestedRows) && requestedRows > 0 ? Math.floor(requestedRows) : DEFAULT_MAX_ROWS
  const total = result.rows.length
  const truncated = total > maxRows
  const shown = truncated ? result.rows.slice(0, maxRows) : result.rows
  const geometry = buildChartGeometry({
    kind: chart.kind,
    columns: result.columns,
    rows: shown,
    x: chart.x,
    y: chart.y,
    width: REPORT_WIDTH,
    height: REPORT_HEIGHT,
    padding: REPORT_PADDING,
  })
  const notice = truncated
    ? `<div class="notice">已截断：共 ${total} 行，仅展示前 ${maxRows} 行。</div>`
    : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>查询结果报告</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<main>
<h1>查询结果报告</h1>
${notice}
<p class="meta">生成时间：${escapeHtml(formatTime(generatedAt))} · 共 ${total} 行 · ${result.columns.length} 列</p>
<section class="chart">
${renderChartSvg(geometry)}
${renderLegend(geometry)}
</section>
<section class="data">
${renderTable(result.columns, shown)}
</section>
</main>
</body>
</html>`
}
