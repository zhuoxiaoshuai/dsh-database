import { canonicalKnowledgeAction } from '../shared/knowledge-actions.ts'

export type KnowledgeAdmission = {
  /** 规范动作名。 */
  canonical: string
  /** 连接未登录时也允许只读查询，返回空结果。 */
  allowWithoutConnection: boolean
  /** 是否要求当前 generation 与连接一致。 */
  requireGeneration: boolean
}

const READ: Omit<KnowledgeAdmission, 'canonical'> = { allowWithoutConnection: false, requireGeneration: false }
const LIVE_WRITE: Omit<KnowledgeAdmission, 'canonical'> = { allowWithoutConnection: false, requireGeneration: true }
const OFFLINE_EMPTY: Omit<KnowledgeAdmission, 'canonical'> = { allowWithoutConnection: true, requireGeneration: false }

/**
 * 一张表决定知识域的准入。template-* 的行为先按现状锁定：
 * 只要求已保存连接，不要求 live generation；search/cluster 无连接时返回空。
 */
const TABLE: Record<string, Omit<KnowledgeAdmission, 'canonical'>> = {
  'knowledge-search': READ,
  'knowledge-get': READ,
  'knowledge-preview': READ,
  'knowledge-cluster': READ,
  'knowledge-tidy-get': READ,
  'knowledge-publish': LIVE_WRITE,
  'knowledge-rename': READ,
  'knowledge-archive': LIVE_WRITE,
  'knowledge-tidy-apply': LIVE_WRITE,
  'knowledge-tidy-reject': LIVE_WRITE,
  'knowledge-archive-duplicates': LIVE_WRITE,

  'knowledge-template-search': OFFLINE_EMPTY,
  'knowledge-template-cluster': OFFLINE_EMPTY,
  'knowledge-template-get': READ,
  'knowledge-template-preview': READ,
  'knowledge-template-merge-sources': READ,
  'knowledge-template-publish': READ,
  'knowledge-template-rename': READ,
  'knowledge-template-archive': READ,
  'knowledge-template-annotate': READ,
  'knowledge-template-merge-preview': READ,
  'knowledge-template-merge': READ,
  'knowledge-template-unmerge': READ,
  'knowledge-template-tidy-get': READ,
  'knowledge-template-tidy-apply': READ,
  'knowledge-template-tidy-reject': READ,
  'knowledge-template-archive-duplicates': READ,
}

/** 兼容入口调用计数；退役判断用，不参与业务逻辑。 */
export const legacyTemplateUsage = { calls: 0 }

export function knowledgeAdmission(action: unknown): KnowledgeAdmission {
  const canonical = canonicalKnowledgeAction(action)
  const entry = TABLE[canonical]
  if (!entry) throw new Error(`知识动作未登记：${canonical}`)
  return { canonical, ...entry }
}
