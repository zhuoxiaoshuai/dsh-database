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
  /** 连接字段的一句话说明：渲染在「连接信息」标题右侧的问号里，不占正文高度。 */
  help?: { label: string; text: string }
  createInput(options: { passwordStorage?: boolean; editing?: Connection }): SourceConnectionInput
  showCredentials(input: SourceConnectionInput): boolean
  /**
   * 端点行（主机 + 端口 + 关键信息），固定排在连接名称/权限之后、其它字段之前。
   * 关键信息随方言不同（数据库 / Service Name / DB 编号 / Schema / 命名空间），
   * 用 `endpointRow(input, patch, <label className="db-form-label db-form-key">…)` 组装；
   * 文件型（SQLite）与多地址型（Kafka）没有端点行。
   */
  endpoint?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
  /** 端点行之后的剩余建连字段：每个 label 占网格一列，`db-form-row` / `db-form-span` 占整行。没有额外字段（MySQL / Nacos）可省略。bridge 供文件型方言调系统文件框。 */
  fields?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection, bridge?: WorkspaceBridge): React.ReactNode
  /** 连接类开关（加密、TLS 等）：与「记住密码」并排在同一行。 */
  flags?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
  /** 开关打开后才出现的补充输入（如 CA 证书），渲染在开关行下方整行。 */
  afterFlags?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
  /** 引擎专属低频项：进「高级设置」折叠区，默认不展示。 */
  advanced?(input: SourceConnectionInput, patch: (value: Partial<SourceConnectionInput>) => void, editing?: Connection): React.ReactNode
}
