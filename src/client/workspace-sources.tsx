import React from 'react'
import type { Connection, ConnectionWorkbench, WorkspaceBridge } from '../shared/workbench.ts'
import type { ConnectionWorkspaceBridge } from './workspace/connection-workspace-bridge.ts'
import type { DataSourceId } from '../shared/data-sources/types.ts'
import { clientModules } from './data-sources/registry.ts'
import type { ClientSourceModule } from './data-sources/types.ts'
import { SourceWorkspace } from './workspace/source/source-workspace.tsx'
import { useWorkspaceNavigation, type WorkspaceNavigation } from './workspace/source/workspace-navigation.ts'
import type { CatalogObjectSelection } from './workspace/workspace-action.ts'
import type { ObjectListState } from './workspace/source/object-list.ts'

export type WorkspaceSourceContext = {
  navigation?: WorkspaceNavigation
  host: ConnectionWorkspaceBridge
  connection: Connection
  /** 工作台级页签下，源侧可能需要跨连接解析页签目标。 */
  connections?: readonly Connection[]
  /** 按连接取 scoped bridge：页签目标可能不是当前工作区连接。 */
  hostFor?(connectionId: string): ConnectionWorkspaceBridge
  /** 新建查询：工作台统一入口，写入工作台级页签。 */
  openQuery?(schema?: string, sql?: string): void
  /** 关闭页签统一走工作台：脏态确认与「保存并关闭」都在那里，避免每个连接各持一份。 */
  requestCloseTab?(id: string): void
  /** 页签把自己的保存句柄交给工作台，供关闭确认里「保存并关闭」使用。 */
  registerSaveHandle?(tabId: string, handler?: () => Promise<boolean>): void
  sql?: ReturnType<typeof import('./sql/catalog-controller.ts').useSqlCatalogController>
  refreshToken: number
  catalogRoot: string
  /** 左树分类根（Kafka topics/groups 等），只用于树自身的展开与高亮。 */
  onCatalogRoot?(id: string): void
  /** 左树具体对象：Topic / 消费组都打开详情页签。 */
  onCatalogObject?(root: string, selection: CatalogObjectSelection): void
  /** 对象列表状态唯一写入通道：只更新唯一对象页签的 state.lists，不激活。 */
  onHomeList?(list: ObjectListState): void
  onWorkbench?(id: string, patch: ConnectionWorkbench): void
  /** 页签草稿锚点（O3）：只写本页签记录，回写会话文档仍走各自显式动作。 */
  onPaneDraft?(draft: import('../shared/workbench.ts').PaneDraft): void

}

export type WorkspaceSource = {id:DataSourceId;render(context:WorkspaceSourceContext):React.ReactElement}

export function StandardSourceMount({ module, context }: { module: ClientSourceModule; context: WorkspaceSourceContext }) {
  // 工作台注入的 navigation 是唯一真相；没有注入时源侧自持（Redis/Nacos 等独立面板）。
  const localNavigation = useWorkspaceNavigation()
  const navigation = context.navigation ?? localNavigation
  const bindings = module.workspace.useBindings({ ...context, navigation })
  return <SourceWorkspace bridge={context.host as WorkspaceBridge} connection={context.connection} navigation={navigation} {...bindings} />
}

export const workspaceSources = {get(id:DataSourceId):WorkspaceSource {
  const module=clientModules.get(id)
  return {id,render:context=><StandardSourceMount module={module} context={context}/>}
}}
