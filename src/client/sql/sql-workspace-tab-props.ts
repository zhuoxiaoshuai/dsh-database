import type { ReactNode } from 'react'
import type { Connection, KnowledgeTabBinding, WorkspaceBridge } from '../../shared/workbench.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import type { SimilarHit } from './knowledge-dialogs.tsx'

export type SqlWorkspaceTabProps = {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  schemas: string[]
  cache: SchemaCache
  initialSql: string
  tabId?: string
  tabName?: string
  savedExperience?: boolean
  /** 与经验条目的绑定；有绑定时保存直接写回条目，不再弹保存弹窗。 */
  binding?: KnowledgeTabBinding
  /** 外部动作（合并改绑）用递增序号强制刷新正文与绑定镜像。 */
  contentEpoch?: number
  templateReloadKey?: number
  active?: boolean
  /** 页签顶栏首行最左插槽（页签返回按钮）。 */
  leading?: ReactNode
  onStatus(status: { rows?: number; elapsedMs?: number; failed?: boolean; message?: string }): void
  onSql(sql: string): void
  onSavedExperience(): void
  /** 保存成功后的回执：原地绑定/更新页签，不关闭也不跳转。 */
  onBound?(binding: KnowledgeTabBinding): void
  /** 绑定页签头部的标题输入：提交后立刻镜像到页签名（脏点由本地差异决定）。 */
  onTitle?(title: string): void
  /** 把脏状态抬到页签条，供脏点与关闭确认使用。 */
  onDirty?(dirty: boolean, gridDirty: boolean, unverified: boolean): void
  /** 关闭确认里「保存并关闭」需要的保存句柄。 */
  onSaveHandle?(handler: (() => Promise<boolean>) | undefined): void
  /** 只读横幅里的「关闭页签」。 */
  onCloseTab?(): void
  /** 保存弹窗里命中相似条目时，另存为新条目并直接打开对比页（target=新条目，source=相似条目）。 */
  onCompareMerge?(templateId: string, similarId: string): void
  /** 命中完全相同的条目时，直接打开已有条目查看。 */
  onOpenSimilar?(templateId: string): void
  /** 绑定页签的「相似 N」：带上当前比对结果，由工作区统一弹相似列表。 */
  onSimilar?(entryId: string, hits: SimilarHit[]): void
  onSchemaChange(schema: string): void
  /** 未连接目标胶囊里的「连接」：由工作区切回该连接。 */
  onConnect?(): void
}
