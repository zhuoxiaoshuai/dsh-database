/** 图表几何计算：纯函数，不触碰 DOM，供 SVG 渲染与离线报告共用。 */

export type ChartKind = 'line' | 'bar' | 'pie'

/** 结果单元格在图表层的输入形态；空串/null 视为缺失，非数值跳过。 */
export type ChartCell = string | number | null | undefined

export type ChartGeometryInput = {
  kind: ChartKind
  columns: readonly string[]
  rows: readonly (readonly ChartCell[])[]
  /** X 列索引（类目轴）。 */
  x: number
  /** Y 列索引集合；饼图只取第一个。 */
  y: readonly number[]
  width: number
  height: number
  /** 画布内边距，默认 32。 */
  padding?: number
}

export type ChartPoint = {
  seriesIndex: number
  seriesName: string
  x: number
  y: number
  value: number
  /** 截断后的类目标签（用于轴标签）。 */
  label: string
  /** 完整类目值（用于 <title>）。 */
  fullLabel: string
}

export type ChartBar = ChartPoint & { width: number; height: number }

export type ChartSlice = {
  seriesIndex: number
  seriesName: string
  label: string
  fullLabel: string
  value: number
  /** 占总量的比例（0-1）。 */
  ratio: number
  /** 弧度，起点 -π/2（12 点方向）。 */
  startAngle: number
  endAngle: number
}

export type ChartTick = { value: number; y: number; label: string }
export type ChartLegendItem = { seriesIndex: number; name: string }
export type ChartCategory = { label: string; fullLabel: string; x: number }
export type ChartRect = { x: number; y: number; width: number; height: number }

export type ChartGeometry = {
  kind: ChartKind
  plot: ChartRect
  /** 0 值对应的像素 Y；空数据为 null。 */
  zeroY: number | null
  min: number
  max: number
  points: ChartPoint[]
  bars: ChartBar[]
  slices: ChartSlice[]
  ticks: ChartTick[]
  legend: ChartLegendItem[]
  categories: ChartCategory[]
  empty: boolean
}

export const CHART_LABEL_MAX = 12

/** 多系列：同一 accent 色相用透明度 + 虚线型区分，不引入新颜色。 */
export const CHART_SERIES_OPACITY = [1, 0.75, 0.5, 0.3]
export const CHART_SERIES_DASH = ['', '8 4', '2 3', '10 4 2 4']
/** 饼图：accent 的透明度阶梯。 */
export const CHART_PIE_OPACITY = [1, 0.8, 0.65, 0.5, 0.38, 0.28]

/** 扇形路径；整圆需要拆成两段弧，否则起终点重合不渲染。React 与离线报告共用。 */
export function arcPath(slice: ChartSlice, cx: number, cy: number, radius: number): string {
  const start = slice.startAngle
  const end = slice.endAngle
  if (end - start >= Math.PI * 2 - 1e-6) {
    return `M ${cx} ${cy} L ${cx} ${cy - radius} A ${radius} ${radius} 0 1 1 ${cx} ${cy + radius} A ${radius} ${radius} 0 1 1 ${cx} ${cy - radius} Z`
  }
  const x1 = cx + radius * Math.cos(start)
  const y1 = cy + radius * Math.sin(start)
  const x2 = cx + radius * Math.cos(end)
  const y2 = cy + radius * Math.sin(end)
  const large = end - start > Math.PI ? 1 : 0
  return `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`
}

const DEFAULT_PADDING = 32
const TICK_COUNT = 5

/** 数值转换：空串/null/非有限数 → null；负值与 0 原样保留。 */
export function parseChartNumber(value: ChartCell): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const text = value.trim()
  if (!text) return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

/** 找出至少含一个数值的列索引，供图表视图筛选 Y 列。 */
export function numericColumnIndexes(columns: readonly string[], rows: readonly (readonly ChartCell[])[]): number[] {
  const indexes: number[] = []
  for (let index = 0; index < columns.length; index += 1) {
    if (rows.some(row => parseChartNumber(row[index]) !== null)) indexes.push(index)
  }
  return indexes
}

/** 超过 12 字符截断显示，完整值由调用方保留在 fullLabel。 */
export function truncateChartLabel(value: string): string {
  return value.length > CHART_LABEL_MAX ? `${value.slice(0, CHART_LABEL_MAX)}…` : value
}

function cellLabel(value: ChartCell): string {
  if (value === null || value === undefined) return ''
  return typeof value === 'string' ? value : String(value)
}

function round(value: number): number {
  return Math.round(value * 1e9) / 1e9
}

function formatTick(value: number): string {
  const rounded = round(value)
  if (Object.is(rounded, -0)) return '0'
  return String(rounded)
}

function resolveYIndexes(columns: readonly string[], y: readonly number[]): number[] {
  const seen = new Set<number>()
  const indexes: number[] = []
  for (const index of y) {
    if (!Number.isInteger(index) || index < 0 || index >= columns.length || seen.has(index)) continue
    seen.add(index)
    indexes.push(index)
  }
  return indexes
}

type Category = { label: string; fullLabel: string; values: (number | null)[] }

/** 5 档 nice ticks：把跨度扩到刻度整数倍，并保证 0 基准落在刻度上。 */
function niceScale(min: number, max: number, count: number): { niceMin: number; niceMax: number; step: number } {
  const span = max - min
  if (!Number.isFinite(span) || span <= 0) return { niceMin: min, niceMax: min + 1, step: 1 }
  const rawStep = span / Math.max(1, count - 1)
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const residual = rawStep / magnitude
  const factor = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10
  const step = round(factor * magnitude)
  return {
    niceMin: round(Math.floor(min / step) * step),
    niceMax: round(Math.ceil(max / step) * step),
    step,
  }
}

function buildTicks(niceMin: number, niceMax: number, step: number, yOf: (value: number) => number): ChartTick[] {
  const count = Math.round((niceMax - niceMin) / step)
  if (!Number.isFinite(count) || count < 0 || count > 20) {
    return [niceMin, niceMax].map(value => ({ value, y: yOf(value), label: formatTick(value) }))
  }
  const ticks: ChartTick[] = []
  for (let index = 0; index <= count; index += 1) {
    const value = round(niceMin + index * step)
    ticks.push({ value, y: yOf(value), label: formatTick(value) })
  }
  return ticks
}

function emptyGeometry(kind: ChartKind, plot: ChartRect, legend: ChartLegendItem[]): ChartGeometry {
  return {
    kind,
    plot,
    zeroY: null,
    min: 0,
    max: 1,
    points: [],
    bars: [],
    slices: [],
    ticks: [],
    legend,
    categories: [],
    empty: true,
  }
}

function chartPlot(width: number, height: number, padding: number): ChartRect {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0
  const safeHeight = Number.isFinite(height) ? Math.max(0, height) : 0
  const inset = Math.max(0, padding)
  return {
    x: inset,
    y: inset,
    width: Math.max(0, safeWidth - inset * 2),
    height: Math.max(0, safeHeight - inset * 2),
  }
}

function buildCartesian(
  input: ChartGeometryInput,
  plot: ChartRect,
  xIndex: number,
  yIndexes: number[],
): ChartGeometry {
  const seriesNames = yIndexes.map(index => input.columns[index] ?? `Y${index + 1}`)
  const legend: ChartLegendItem[] = seriesNames.map((name, seriesIndex) => ({ name, seriesIndex }))
  const categories: Category[] = []
  for (const row of input.rows) {
    const values = yIndexes.map(index => parseChartNumber(row[index]))
    // 整行 Y 都不可数值化时跳过该行，避免空类目占用 x 轴。
    if (values.every(value => value === null)) continue
    const fullLabel = cellLabel(row[xIndex])
    categories.push({ label: truncateChartLabel(fullLabel), fullLabel, values })
  }
  if (!categories.length) return emptyGeometry(input.kind, plot, legend)

  let min = 0
  let max = 0
  for (const category of categories) {
    for (const value of category.values) {
      if (value === null) continue
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  // 全 0 时给一个安全跨度，避免除零。
  const scaleMax = max === min ? min + 1 : max
  const scale = niceScale(min, scaleMax, TICK_COUNT)
  const span = scale.niceMax - scale.niceMin
  const yOf = (value: number): number => plot.y + (span === 0 ? plot.height : (plot.height * (scale.niceMax - value)) / span)
  const zeroY = yOf(0)
  const ticks = buildTicks(scale.niceMin, scale.niceMax, scale.step, yOf)

  if (input.kind === 'line') {
    const xOf = (index: number): number => categories.length <= 1
      ? plot.x + plot.width / 2
      : plot.x + (plot.width * index) / (categories.length - 1)
    const points: ChartPoint[] = []
    for (let seriesIndex = 0; seriesIndex < yIndexes.length; seriesIndex += 1) {
      categories.forEach((category, index) => {
        const value = category.values[seriesIndex]
        if (value === null) return
        points.push({
          seriesIndex,
          seriesName: seriesNames[seriesIndex],
          x: xOf(index),
          y: yOf(value),
          value,
          label: category.label,
          fullLabel: category.fullLabel,
        })
      })
    }
    return {
      kind: input.kind,
      plot,
      zeroY,
      min: scale.niceMin,
      max: scale.niceMax,
      points,
      bars: [],
      slices: [],
      ticks,
      legend,
      categories: categories.map((category, index) => ({ label: category.label, fullLabel: category.fullLabel, x: xOf(index) })),
      empty: points.length === 0,
    }
  }

  const band = categories.length ? plot.width / categories.length : 0
  const inner = band * 0.8
  const barWidth = inner / Math.max(1, yIndexes.length)
  const bars: ChartBar[] = []
  for (let seriesIndex = 0; seriesIndex < yIndexes.length; seriesIndex += 1) {
    categories.forEach((category, index) => {
      const value = category.values[seriesIndex]
      if (value === null) return
      const valueY = yOf(value)
      bars.push({
        seriesIndex,
        seriesName: seriesNames[seriesIndex],
        x: plot.x + band * index + (band - inner) / 2 + seriesIndex * barWidth,
        y: Math.min(valueY, zeroY),
        width: barWidth,
        height: Math.abs(valueY - zeroY),
        value,
        label: category.label,
        fullLabel: category.fullLabel,
      })
    })
  }
  return {
    kind: input.kind,
    plot,
    zeroY,
    min: scale.niceMin,
    max: scale.niceMax,
    points: [],
    bars,
    slices: [],
    ticks,
    legend,
    categories: categories.map((category, index) => ({ label: category.label, fullLabel: category.fullLabel, x: plot.x + band * (index + 0.5) })),
    empty: bars.length === 0,
  }
}

function buildPie(
  input: ChartGeometryInput,
  plot: ChartRect,
  xIndex: number,
  yIndexes: number[],
): ChartGeometry {
  const yIndex = yIndexes[0]
  const seriesName = yIndex === undefined ? '' : input.columns[yIndex] ?? `Y${yIndex + 1}`
  if (yIndex === undefined) return emptyGeometry('pie', plot, [])
  const items: { label: string; fullLabel: string; value: number }[] = []
  let total = 0
  for (const row of input.rows) {
    const value = parseChartNumber(row[yIndex])
    // 饼图只接受正数：0 与负值无法映射成扇形。
    if (value === null || value <= 0) continue
    const fullLabel = cellLabel(row[xIndex])
    items.push({ label: truncateChartLabel(fullLabel), fullLabel, value })
    total += value
  }
  if (!items.length || total <= 0) return emptyGeometry('pie', plot, [])
  const slices: ChartSlice[] = []
  let startAngle = -Math.PI / 2
  items.forEach((item, seriesIndex) => {
    const ratio = item.value / total
    const endAngle = startAngle + ratio * Math.PI * 2
    slices.push({
      seriesIndex,
      seriesName,
      label: item.label,
      fullLabel: item.fullLabel,
      value: item.value,
      ratio,
      startAngle,
      endAngle,
    })
    startAngle = endAngle
  })
  return {
    kind: 'pie',
    plot,
    zeroY: null,
    min: 0,
    max: total,
    points: [],
    bars: [],
    slices,
    ticks: [],
    legend: items.map((item, seriesIndex) => ({ name: item.label, seriesIndex })),
    categories: [],
    empty: false,
  }
}

/** 折线点串（SVG path d）：M x y L x y …；图表 SVG 与导出的 HTML 报告共用。 */
export function linePath(points: ChartPoint[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ')
}

/** 计算图表几何数据；空数据、单点、负值、超长标签与非数值列均安全返回。 */
export function buildChartGeometry(input: ChartGeometryInput): ChartGeometry {
  const plot = chartPlot(input.width, input.height, input.padding ?? DEFAULT_PADDING)
  const xIndex = Number.isInteger(input.x) && input.x >= 0 && input.x < input.columns.length ? input.x : 0
  const yIndexes = resolveYIndexes(input.columns, input.y)
  return input.kind === 'pie'
    ? buildPie(input, plot, xIndex, yIndexes)
    : buildCartesian(input, plot, xIndex, yIndexes)
}
