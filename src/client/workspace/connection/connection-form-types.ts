import type React from 'react'
import type { Connection, SourceConnectionInput, WorkspaceBridge } from '../../../shared/workbench.ts'

export const sqlConnectionPermissionNote = '只读环境 AI 无增删改；SIT AI 可直接写。'

/**
 * 连接表单的唯一结构契约，规则见 docs/connection-form-spec.md。
 * 正文只放控件：说明一律进标题右侧的问号，引擎专属低频项进「高级设置」。
 */
export type ConnectionFormSource = {
  importText?: import('../../../shared/connection-text.ts').ConnectionTextImporter
  id: SourceConnectionInput['dialect']
  displayName: string
  /** 权限分级说明：只作为「权限」问号里的内容，不渲染成正文段落。 */
  permissionNote: string
  /** 连接字段的一句话说明：渲染在标题方言徽章旁的问号里（DialogFrame.titleExtra），不占正文高度。 */
  help?: { label: string; text: string }
  createInput(options: { passwordStorage?: boolean; editing?: Connection }): SourceConnectionInput
  showCredentials(input: SourceConnectionInput): boolean
  /**
   * 端点行（主机 + 端口 + 定位字段），固定排在连接名称/权限之后、其它字段之前。
   * 第三列随方言不同（数据库 / Service Name / DB 编号 / Schema / 命名空间），
   * 用 `ConnectionField`（`className="db-form-key"` / `db-port`）配合 `endpointRow` 的 6/2/4 轨道组装；必填与否都不许省掉第三列。
   * 文件型（SQLite）与多地址型（Kafka）没有端点行。
   */
  endpoint?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
  /** 端点行之后的剩余建连字段：一律用 `ConnectionField` 渲染（普通字段自动 span 6，整行加 `db-form-span`）。bridge 供文件型方言调系统文件框。 */
  fields?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection, bridge?: WorkspaceBridge): React.ReactNode
  /** 连接类开关（加密、TLS 等）：由 `ConnectionCheck` 组成，与「记住密码」并排在同一 `.db-form-checks` 容器。 */
  flags?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
  /** 开关打开后才出现的补充输入（如 CA 证书），用 `ConnectionField` 渲染在开关行下方整行。 */
  afterFlags?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
  /** 引擎专属低频项：用 `ConnectionField` 渲染进「高级设置」折叠区，默认不展示。 */
  advanced?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
}
