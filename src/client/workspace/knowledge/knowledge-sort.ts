/** 查询列表共用的排序档位与文案：SQL 查询页与命令源查询页保持同一口径。 */
export type KnowledgeSortKey = 'updated' | 'title' | 'version'

export const KNOWLEDGE_SORT_LABEL: Record<KnowledgeSortKey, string> = { updated: '最近更新', title: '标题', version: '版本' }

export const KNOWLEDGE_SORT_KEYS: readonly KnowledgeSortKey[] = ['updated', 'title', 'version']
