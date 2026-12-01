import type { TreeFocus } from './tree-focus.ts'
import type { KnowledgeTreeAction, QueriesScope } from './workspace/workspace-action.ts'

export type ObjectKind = 'table' | 'view'

export type TreePaneActions = {
  activateSchema(name: string): void
  showHomeFolder(kind: ObjectKind): void
  focusTree(next: TreeFocus): void
  highlight(name: string, kind: ObjectKind): void
  openObject(schema: string, table: string, kind: ObjectKind): void
  openContextMenu(event: { clientX: number; clientY: number; currentTarget?: EventTarget | null }, schema: string, table: string, kind: ObjectKind): void
  refresh(): void
  /** 点左树「查询」分组：开对应库的查询列表页签；连接级没有查询入口。 */
  openQueries(scope: QueriesScope): void
  /** 树上的「新建查询」：复用现有新建 SQL 页签路径。 */
  openNewQuery(): void
  /** 树上查询条目的动作；条目内容由工作区按连接读取。 */
  knowledge(id: string, action: KnowledgeTreeAction): void
}
