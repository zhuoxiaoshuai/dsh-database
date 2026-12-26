/** 一屏至少放下的服务页签数：数量在此以内时优先压缩到不出现横向滚动。 */
export const TAB_STRIP_MIN_VISIBLE = 10

export type TabWidthMetrics = {
  /** 未压缩时的页签总宽（含图标、序号、内边距与关闭按钮）。 */
  width: number
  /** 未压缩时的文字区宽度（.db-task-fit 的实测宽度）。 */
  textWidth: number
}

export type TabWidthOptions = {
  /** 小溢出保护阈值，一般取一个字的宽度（字号）；0 表示关闭。 */
  grace?: number
  minVisible?: number
}

type WaterFill = { texts: number[]; cap: number; floorBound: boolean }

/**
 * 对文字区宽度做水填分配：自然宽放得下就原样保留；
 * 否则找最大的统一上限 cap，使 Σ min(文字自然宽, max(下限, cap)) ≤ 文字预算。
 */
function waterFillText(texts: readonly number[], lower: readonly number[], budget: number): WaterFill {
  const count = texts.length
  if (count === 0) return { texts: [], cap: 0, floorBound: false }
  const total = texts.reduce((sum, width) => sum + width, 0)
  if (total <= budget + 1e-6) return { texts: [...texts], cap: Math.max(...texts), floorBound: false }
  const lowerSum = lower.reduce((sum, width) => sum + width, 0)
  if (lowerSum >= budget - 1e-6) return { texts: [...lower], cap: 0, floorBound: true }
  let low = 0
  let high = Math.max(...texts)
  for (let step = 0; step < 48; step += 1) {
    const cap = (low + high) / 2
    let used = 0
    for (let index = 0; index < count; index += 1) {
      used += Math.min(texts[index], Math.max(lower[index], cap))
    }
    if (used <= budget) low = cap
    else high = cap
  }
  return {
    texts: texts.map((width, index) => Math.min(width, Math.max(lower[index], low))),
    cap: low,
    floorBound: false,
  }
}

/**
 * 溢出时各服务页签的宽度分配：
 * 1. 固定 chrome（图标、序号、内边距、关闭位）不参与压缩，只对文字区做水填：
 *    长页签收敛到同一文字上限 cap，短文字页签保持完整，因此相同文字数不再因为 chrome 不同而少显示字。
 * 2. 小溢出保护：只比 cap 多一个字以内的页签尽量保留自然宽，避免触发省略号后多吞一个字；
 *    多出的宽度由明显更长的页签承担（至少比它长一个字以上），近似等长的页签仍按水填法公平分摊。
 * 3. 下限取「一屏 minVisible 个」的均分宽度；数量超过导致放不下时返回下限，由外层回退横向滚动。
 */
export function allocateTabWidths(
  metrics: readonly TabWidthMetrics[],
  availableWidth: number,
  gap = 0,
  options: TabWidthOptions = {},
): number[] {
  const count = metrics.length
  if (count === 0) return []
  const widths = metrics.map(item => (Number.isFinite(item.width) && item.width > 0 ? item.width : 0))
  const texts = metrics.map((item, index) => {
    const text = Number.isFinite(item.textWidth) ? Math.max(0, item.textWidth) : widths[index]
    return Math.min(widths[index], text)
  })
  const chrome = widths.map((width, index) => width - texts[index])
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return widths

  const spacing = Math.max(0, gap) * (count - 1)
  const budget = availableWidth - spacing
  if (budget <= 0) return widths.map(() => 0)
  const total = widths.reduce((sum, width) => sum + width, 0)
  if (total <= budget + 1e-6) return widths

  const visible = Math.max(1, Math.floor(options.minVisible ?? TAB_STRIP_MIN_VISIBLE))
  const oneScreenFloor = Math.max(0, (availableWidth - Math.max(0, gap) * (visible - 1)) / visible)
  const floor = count <= visible ? Math.min(oneScreenFloor, budget / count) : oneScreenFloor
  const lower = texts.map((text, index) => Math.min(text, Math.max(0, floor - chrome[index])))
  const chromeSum = chrome.reduce((sum, value) => sum + value, 0)
  const textBudget = budget - chromeSum
  const lowerWidths = texts.map((_, index) => chrome[index] + lower[index])
  const lowerWidthSum = lowerWidths.reduce((sum, width) => sum + width, 0)
  if (textBudget < lower.reduce((sum, value) => sum + value, 0) - 1e-6 || lowerWidthSum >= budget - 1e-6) {
    return lowerWidths
  }

  const base = waterFillText(texts, lower, textBudget)
  const grace = Math.max(0, options.grace ?? 0)
  if (grace <= 0 || base.floorBound) return base.texts.map((text, index) => chrome[index] + text)

  const maxText = Math.max(...texts)
  const epsilon = 0.05
  const candidates: { index: number; cost: number }[] = []
  const fixed = new Set<number>()
  for (let index = 0; index < count; index += 1) {
    const natural = texts[index]
    const allocated = base.texts[index]
    if (natural <= allocated + epsilon) { fixed.add(index); continue }
    // 只保护由 cap 决定（非被下限兜住）、超出不超过一个字、且确实存在明显更长页签来吸收的页签。
    if (allocated <= base.cap + epsilon && natural - base.cap <= grace + epsilon && maxText > natural + grace + epsilon) {
      candidates.push({ index, cost: natural - lower[index] })
    }
  }
  if (candidates.length === 0) return base.texts.map((text, index) => chrome[index] + text)

  let fixedNatural = 0
  let shrinkLower = 0
  for (let index = 0; index < count; index += 1) {
    if (fixed.has(index)) fixedNatural += texts[index]
    else shrinkLower += lower[index]
  }
  candidates.sort((left, right) => left.cost - right.cost)
  let protectedCount = 0
  for (const candidate of candidates) {
    const nextFixed = fixedNatural + texts[candidate.index]
    const nextLower = shrinkLower - lower[candidate.index]
    if (nextFixed + nextLower > textBudget + 1e-6) continue
    fixed.add(candidate.index)
    fixedNatural = nextFixed
    shrinkLower = nextLower
    protectedCount += 1
  }
  if (protectedCount === 0) return base.texts.map((text, index) => chrome[index] + text)

  const pool: number[] = []
  for (let index = 0; index < count; index += 1) if (!fixed.has(index)) pool.push(index)
  const filled = waterFillText(pool.map(index => texts[index]), pool.map(index => lower[index]), textBudget - fixedNatural)
  const finalTexts = texts.map((text, index) => fixed.has(index) ? text : 0)
  pool.forEach((index, position) => { finalTexts[index] = filled.texts[position] })
  return finalTexts.map((text, index) => chrome[index] + text)
}