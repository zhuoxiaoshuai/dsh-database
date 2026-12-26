/** 统一多选模型：树 / 分组 / 表头共用同一套三态与级联规则。 */

export type CheckState = 'unchecked' | 'mixed' | 'checked'

export type SelectionTreeNode = {
  id: string
  children?: readonly SelectionTreeNode[]
}

/** 由已选数与可选总数派生三态；没有可选项时始终未选。 */
export function checkState(selectedCount: number, totalCount: number): CheckState {
  if (totalCount <= 0 || selectedCount <= 0) return 'unchecked'
  return selectedCount >= totalCount ? 'checked' : 'mixed'
}

/** 批量勾选/取消指定 ID；返回新集合，不修改入参。 */
export function toggleIds<T>(current: ReadonlySet<T>, ids: readonly T[], checked: boolean): Set<T> {
  const next = new Set(current)
  for (const id of ids) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  return next
}

/** 按树顺序收集全部节点 ID（含各级父节点）。 */
export function collectTreeIds(roots: readonly SelectionTreeNode[]): string[] {
  const ids: string[] = []
  const visit = (node: SelectionTreeNode) => {
    ids.push(node.id)
    for (const child of node.children ?? []) visit(child)
  }
  for (const root of roots) visit(root)
  return ids
}

function findTreeNode(roots: readonly SelectionTreeNode[], id: string): SelectionTreeNode | undefined {
  for (const root of roots) {
    if (root.id === id) return root
    const hit = findTreeNode(root.children ?? [], id)
    if (hit) return hit
  }
  return undefined
}

function subtreeCount(selected: ReadonlySet<string>, node: SelectionTreeNode): { total: number; picked: number } {
  let total = 1
  let picked = selected.has(node.id) ? 1 : 0
  for (const child of node.children ?? []) {
    const childCount = subtreeCount(selected, child)
    total += childCount.total
    picked += childCount.picked
  }
  return { total, picked }
}

/**
 * 规范化树选择集：
 * - 叶子状态由是否在集合中决定；
 * - 父节点仅当全部子节点/子树都选中时计入集合，否则退出；
 * - 不在当前树内的陈旧 ID 一并清除。
 */
export function normalizeTreeSelection(selected: ReadonlySet<string>, roots: readonly SelectionTreeNode[]): Set<string> {
  const next = new Set(selected)
  const known = new Set<string>()
  const visit = (node: SelectionTreeNode): boolean => {
    known.add(node.id)
    const children = node.children ?? []
    if (!children.length) return next.has(node.id)
    let all = true
    for (const child of children) {
      if (!visit(child)) all = false
    }
    if (all) next.add(node.id)
    else next.delete(node.id)
    return all
  }
  for (const root of roots) visit(root)
  for (const id of next) {
    if (!known.has(id)) next.delete(id)
  }
  return next
}

/**
 * 切换树节点：
 * - 已选（checked）→ 取消整棵子树；
 * - 未选 / 半选 → 选中整棵子树；
 * 之后统一规范化祖先，使父级状态与子树实时一致。
 */
export function toggleTreeSelection(selected: ReadonlySet<string>, roots: readonly SelectionTreeNode[], targetId: string): Set<string> {
  const target = findTreeNode(roots, targetId)
  if (!target) return normalizeTreeSelection(selected, roots)
  const ids = collectTreeIds([target])
  const { total, picked } = subtreeCount(selected, target)
  const next = toggleIds(selected, ids, checkState(picked, total) !== 'checked')
  return normalizeTreeSelection(next, roots)
}

/** 一次性计算每个节点由子树派生的三态（checked / mixed / unchecked）。 */
export function treeSelectionStates(selected: ReadonlySet<string>, roots: readonly SelectionTreeNode[]): Map<string, CheckState> {
  const states = new Map<string, CheckState>()
  const visit = (node: SelectionTreeNode): { total: number; picked: number } => {
    let total = 1
    let picked = selected.has(node.id) ? 1 : 0
    for (const child of node.children ?? []) {
      const childCount = visit(child)
      total += childCount.total
      picked += childCount.picked
    }
    states.set(node.id, checkState(picked, total))
    return { total, picked }
  }
  for (const root of roots) visit(root)
  return states
}