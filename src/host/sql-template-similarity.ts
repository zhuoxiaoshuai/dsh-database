import type { NormalizedTemplate, TemplateFeatures } from './sql-template-normalizer.ts'
import type { KnowledgeTidySnapshot } from '../shared/knowledge.ts'
import { isWritableLineageHead } from './sql-template-lineage.ts'
import { matchSearchFields, searchTerms } from '../shared/search-match.mjs'

export type TemplateIndex = {
  id: string
  familyId: string
  lineageId?: string
  lineageAmbiguous?: boolean
  version: number
  title: string
  summary: string
  tags: string[]
  normalizedSql: string
  originalSql?: string
  fingerprint: string
  features: TemplateFeatures
  unpublished?: boolean
  archived: boolean
  usageCount: number
  updatedAt: string
  dialect?: string
  connectionId?: string
}

export type SimilarityHit = {
  expectedSnapshot?: KnowledgeTidySnapshot
  id: string
  familyId: string
  version: number
  title: string
  score: number
  reasons: string[]
  unpublished?: boolean
  /** 身份信息：连接、方言、涉及的表，供相似列表直接展示，不做额外推断。 */
  connectionId?: string
  dialect?: string
  tables: string[]
  /** 规范化文本完全一致，保存时会自动合并到该条。结构指纹相同但文本不同时为 false。 */
  exact: boolean
}

function jaccard(a: string[], b: string[]): number {
  const left = new Set(a.map(v => v.toLowerCase()))
  const right = new Set(b.map(v => v.toLowerCase()))
  // 两边都没有可比对的对象时是「没有证据」，不是「完全相同」（用户 2026-11-23）。
  // 两条未解析 SQL 的 tables/columns/conditions/joins 全是空，旧算法会给出 1.0，
  // 再叠上同为 select 的 0.18，凑出 0.82 的假相似。
  if (!left.size || !right.size) return 0
  let inter = 0
  for (const item of left) if (right.has(item)) inter++
  return inter / new Set([...left, ...right]).size
}

function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z0-9_\u4e00-\u9fff]+/).filter(item => item.length > 1)
}

function overlap(a: string, b: string): number {
  const left = tokens(a), right = new Set(tokens(b))
  if (!left.length) return 0
  return left.filter(item => right.has(item)).length / left.length
}

function scoreFeatures(a: TemplateFeatures, b: TemplateFeatures): { score: number; reasons: string[] } {
  const reasons: string[] = []
  let score = 0
  // 未解析侧的 operation 只是关键字猜的（两边都是 select 并不代表是同一种查询），
  // 不能拿它当「结构相同」的证据；仅凭标题/标签重叠也到不了 0.35 的可合并阈值。
  if (!a.parseOk || !b.parseOk) {
    reasons.push('存在未解析语句，不能只凭操作类型判断可合并')
    return { score: 0, reasons }
  }
  if (a.operation === b.operation) { score += 0.18; reasons.push(`操作同为 ${a.operation}`) }
  else reasons.push(`操作不同：${a.operation} / ${b.operation}`)
  const tables = jaccard(a.tables, b.tables)
  score += tables * 0.28
  if (tables === 1 && a.tables.length) reasons.push('涉及相同表')
  else if (tables > 0) reasons.push('部分表重叠')
  const columns = jaccard(a.columns, b.columns)
  score += columns * 0.16
  const conditions = jaccard(a.conditionColumns, b.conditionColumns)
  score += conditions * 0.12
  const joins = jaccard(a.joins, b.joins)
  score += joins * 0.08
  if (a.risk !== b.risk) { score -= 0.25; reasons.push(`风险不同：${a.risk} / ${b.risk}`) }
  return { score: Math.max(0, Math.min(1, score)), reasons }
}

export function similarTemplates<T extends TemplateIndex>(draft: NormalizedTemplate, templates: T[], limit = 5): SimilarityHit[] {
  const hits: SimilarityHit[] = []
  // 规范化后没有内容（纯注释、只有一个分号）时，空字符串之间相等是假精确匹配：
  // `/* a */` 和 `/* b */` 的 normalizedSql 都是 ''、fingerprint 都是 'raw|'，
  // 旧逻辑直接判 exact=1 并自动合并（用户 2026-11-23 核对打分时发现的第二个误判）。
  const normalized = draft.normalizedSql.trim()
  if (!normalized) return hits
  for (const item of templates) {
    if (item.archived || !item.normalizedSql?.trim()) continue
    const reasons: string[] = []
    let score = 0
    // "相同"只认规范化文本相等：结构指纹不含 AND/OR 等布尔结构，不能据此自动合并。
    const exact = normalized === item.normalizedSql
    if (exact) {
      score = 1
      reasons.push('标准化 SQL 相同')
    } else if (item.fingerprint === draft.fingerprint) {
      score = 0.99
      reasons.push('结构指纹相同，需人工确认')
    } else {
      const structural = scoreFeatures(draft.features, item.features)
      score = structural.score
      reasons.push(...structural.reasons)
      const text = overlap(`${draft.suggestedTitle} ${draft.suggestedSummary} ${draft.suggestedTags.join(' ')}`, `${item.title} ${item.summary} ${item.tags.join(' ')}`)
      score = Math.min(1, score + text * 0.12)
      if (text > 0.4) reasons.push('标题或标签相近')
      if (!draft.features.parseOk || !item.features.parseOk) {
        score = Math.min(score, 0.49)
        reasons.push('存在未解析语句，不自动合并')
      }
    }
    if (score >= 0.35) hits.push({
      id: item.id,
      familyId: item.familyId,
      version: item.version,
      title: item.title,
      score: Number(score.toFixed(3)),
      reasons: reasons.slice(0, 4),
      unpublished: item.unpublished,
      connectionId: item.connectionId,
      dialect: item.dialect,
      tables: [...item.features.tables],
      exact,
      ...(typeof item.originalSql === 'string' ? { expectedSnapshot: { text: item.originalSql, title: item.title, summary: item.summary, tags: [...item.tags] } } : {}),
    })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}

export function latestPublishedByFamily<T extends TemplateIndex>(templates: T[]): T[] {
  // Select from complete history: filtering archived heads first would resurrect ancestors.
  return templates.filter(item => item.lineageAmbiguous
    ? !item.archived && !item.unpublished
    : isWritableLineageHead(templates, item))
}

export function searchTemplates<T extends TemplateIndex>(query: string, templates: T[], dialect?: string, connectionId?: string): T[] {
  const needles = searchTerms(query).map(term => term.toLocaleLowerCase())
  const scored = templates.filter(item => !item.archived).map(item => {
    if (connectionId && item.connectionId !== connectionId) return { item, score: 0 }
    if (dialect && item.dialect !== 'any' && item.dialect !== dialect) return { item, score: 0 }
    if (!needles.length) return { item, score: 0.01 + Math.min(item.usageCount, 20) / 100 }
    const matched = matchSearchFields(query, [
      { text: item.title, weight: 1 },
      { text: item.features.tables.join(' '), weight: 0.8 },
      { text: item.tags.join(' '), weight: 0.7 },
      { text: item.summary, weight: 0.5 },
      { text: item.features.columns.join(' '), weight: 0.4 },
    ])
    if (!matched.matched) return { item, score: 0 }
    let score = matched.score
    for (const needle of needles) {
      if (item.features.tables.some(table => table.toLowerCase() === needle)) score += 1500
      if (item.tags.some(tag => tag.toLowerCase() === needle)) score += 1200
    }
    score += Math.min(item.usageCount, 20) * 10
    return { item, score }
  })
  return scored.filter(row => row.score > 0).sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt)).slice(0, 30).map(row => row.item)
}
