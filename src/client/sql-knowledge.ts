import type { KnowledgeArchiveGuard } from '../shared/knowledge.ts'
import type { WorkspaceBridge } from '../shared/workbench.ts'

/** 合并面板使用的结构字段；与 Host 的 TemplateFeatures 保持同形，界面不重复解析 SQL。 */
export type TemplateMergeFeatures = {
  operation: string
  tables: string[]
  columns: string[]
  conditionColumns: string[]
  joins: string[]
  aggregates: string[]
  groupBy: string[]
  orderBy: string[]
  risk: string
  parseOk: boolean
}

export type TemplateMergeSide = {
  id: string
  title: string
  version: number
  connectionId: string
  dialect: string
  archiveGuard: KnowledgeArchiveGuard
  sql: string
  features: TemplateMergeFeatures
  statements: number
}

export type TemplateMergeBlockCode = 'cross-connection' | 'cross-dialect' | 'same-lineage' | 'archived' | 'not-found'

export type TemplateMergeBlocked = { id: string; title: string; code: TemplateMergeBlockCode; reason: string }

export type TemplateMergePreview = {
  target: TemplateMergeSide
  sides: TemplateMergeSide[]
  blocked: TemplateMergeBlocked[]
}

export type TemplateMergeResult = {
  id: string
  title: string
  version: number
  mergedFrom?: string[]
  mergedAt?: string
  archiveGuard: KnowledgeArchiveGuard
  /** 来源回执：sha256 用于证明合并期间两侧正文一字未改。 */
  mergeSources?: { id: string; title: string; version: number; sha256: string }[]
}

function templateRequest(bridge: WorkspaceBridge): NonNullable<WorkspaceBridge['templates']> {
  if (!bridge.templates) throw new Error('当前工作台不支持经验库操作。')
  return bridge.templates
}

/** 只读：返回左右两侧原文与结构差异，不落盘。 */
export async function previewTemplateMerge(bridge: WorkspaceBridge, input: {
  targetId: string
  sourceIds: string[]
  connectionId: string
  dialect: string
}, signal?: AbortSignal): Promise<TemplateMergePreview> {
  return await templateRequest(bridge)('knowledge-template-merge-preview', input, signal) as unknown as TemplateMergePreview
}

/** 原子保存人工合并后的最终正文；来源条目由 Host 归档。 */
export async function mergeTemplates(bridge: WorkspaceBridge, input: {
  targetId: string
  sourceIds: string[]
  sql: string
  connectionId: string
  dialect: string
  title?: string
  summary?: string
  tags?: string[]
  expectedVersion?: number
  guards?: { id: string; archiveGuard: KnowledgeArchiveGuard }[]
  /** 只保留目标条目：归档来源但不新增版本。 */
  keepTarget?: boolean
}, signal?: AbortSignal): Promise<TemplateMergeResult> {
  return await templateRequest(bridge)('knowledge-template-merge', input, signal) as unknown as TemplateMergeResult
}

/** 撤销合并：归档结果并恢复来源版本链，正文不改。 */
export async function unmergeTemplates(bridge: WorkspaceBridge, input: {
  resultId: string
  connectionId: string
  archiveGuard?: KnowledgeArchiveGuard
}, signal?: AbortSignal): Promise<{ ok: true; archived: string; restored: string[] }> {
  return await templateRequest(bridge)('knowledge-template-unmerge', input, signal) as unknown as { ok: true; archived: string; restored: string[] }
}
