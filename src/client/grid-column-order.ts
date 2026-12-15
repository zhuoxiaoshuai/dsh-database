/**
 * 结果列置顶的纯计算：显示顺序 = 置顶列（按置顶先后）+ 其余列（按结果原顺序）。
 *
 * 只在 SQL 页签内存中生效：调用方按语句文本持有置顶列名，本模块不读写存储、不判断数据源。
 * 坐标约定：这里所有列号都是 `result.columns` 的原始下标，与网格 `data-col` 一致；
 * 渲染顺序另由 `orderByPinned` 给出的「显示位 → 原始下标」排列决定。
 */

/**
 * 列名重复（`select a.id, b.id`）时按名解析会取错列，这类结果整体禁用置顶入口；
 * 空列名同样无法定位。其余情况才允许置顶。
 */
export function canPinColumns(columns: readonly string[]): boolean {
  if (!columns.length) return false
  if (columns.some(name => !name)) return false
  return new Set(columns).size === columns.length
}

/** 置顶列名 → 原始下标：按存储顺序解析，找不到或重复的列名直接忽略。 */
export function pinnedIndices(columns: readonly string[], pinned: readonly string[] | undefined): number[] {
  if (!pinned?.length) return []
  const used = new Set<number>()
  const indices: number[] = []
  for (const name of pinned) {
    const index = columns.indexOf(name)
    if (index < 0 || used.has(index)) continue
    used.add(index)
    indices.push(index)
  }
  return indices
}

/**
 * 显示顺序：置顶列在前，其余列保持结果原顺序。
 * 没有任何生效置顶时返回 undefined——调用方据此走恒等排列，DOM 与未支持置顶前完全一致。
 */
export function orderByPinned(columns: readonly string[], pinned: readonly string[] | undefined): number[] | undefined {
  const head = pinnedIndices(columns, pinned)
  if (!head.length) return undefined
  const used = new Set(head)
  const order = [...head]
  for (let index = 0; index < columns.length; index += 1) if (!used.has(index)) order.push(index)
  return order
}

/** 置顶若干列：按传入顺序追加到置顶段末尾，已置顶的不重复。 */
export function pinColumnNames(pinned: readonly string[] | undefined, names: readonly string[]): string[] {
  const next = [...(pinned ?? [])]
  for (const name of names) if (name && !next.includes(name)) next.push(name)
  return next
}

/** 取消置顶：从置顶段移除，该列自动回到「其余列」里的原位置。 */
export function unpinColumnNames(pinned: readonly string[] | undefined, names: readonly string[]): string[] {
  const drop = new Set(names)
  return (pinned ?? []).filter(name => !drop.has(name))
}

/**
 * 两个原始列下标之间在**显示顺序**上的列集（含两端），用于框选与列头拖选。
 * 恒等排列或无法定位时返回 undefined，让调用方沿用既有的区间语义。
 */
export function columnsBetween(order: readonly number[] | undefined, from: number, to: number): number[] | undefined {
  if (!order) return undefined
  const start = order.indexOf(from), end = order.indexOf(to)
  if (start < 0 || end < 0) return undefined
  const low = Math.min(start, end), high = Math.max(start, end)
  const span = order.slice(low, high + 1)
  if (span.every((column, offset) => column === low + offset)) return undefined
  return span
}
