import type { TreeFocus } from './tree-focus.ts'
import type { KnowledgeTreeAction, QueriesScope } from './workspace/workspace-action.ts'

export type ObjectKind = 'table' | 'view'

export type TreePaneActions = {
  activateSchema(name: string): void
  focusTree(next: TreeFocus): void
  openObject(schema: string, table: string, kind: ObjectKind): void
  openContextMenu(event: { clientX: number; clientY: number; currentTarget?: EventTarget | null }, schema: string, table: string, kind: ObjectKind): void
  refresh(): void
  /** 左树查询分组：切到对象页签的查询分类，不新建页签。 */
  openQueries(scope: QueriesScope): void
  openNewQuery(): void
  knowledge(id: string, action: KnowledgeTreeAction): void
}