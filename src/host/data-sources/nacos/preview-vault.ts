/**
 * Nacos AI 预览的人类核对视图（进程内有界缓存）。
 *
 * AI 预览返回脱敏后的 before/after；此缓存保留同一次预览的完整明文，
 * 仅供人工授权弹窗与授权后的发布/删除前核对，不进入模型上下文或执行记录。
 * 记录按 previewToken 摘要索引，绑定 owner / connection / generation，随 5 分钟预览有效期过期。
 */
import { createHash } from 'node:crypto'

export const NACOS_PREVIEW_REVIEW_TTL = 300_000

/** 与 NacosService 签发预览令牌时的摘要算法一致：sha256(JSON.stringify(token))。 */
export function nacosPreviewReviewId(previewToken: string): string {
  return createHash('sha256').update(JSON.stringify(previewToken)).digest('hex')
}
const MAX_REVIEWS = 64

export type NacosPreviewReview = {
  id: string
  owner: string
  connectionId: string
  generation: string
  connectionName: string
  environment: string
  target: { namespaceId: string; group: string; dataId: string }
  kind: 'create' | 'update' | 'delete'
  type: string
  before: string
  after: string
  /** 本次预览允许修改敏感字段 / text 等内容；UAT 由发布授权把关，SIT 由预览明文授权把关。 */
  allowProtectedEdits: boolean
  expiresAt: number
}

const reviews = new Map<string, NacosPreviewReview>()

function prune(now = Date.now()): void {
  for (const [id, review] of reviews) {
    if (review.expiresAt <= now) reviews.delete(id)
  }
  while (reviews.size >= MAX_REVIEWS) {
    const oldest = reviews.keys().next().value
    if (oldest === undefined) break
    reviews.delete(oldest)
  }
}

export function rememberNacosPreviewReview(review: NacosPreviewReview): void {
  prune()
  reviews.set(review.id, review)
}

export function nacosPreviewReview(id: string, expected?: { owner?: string; connectionId?: string; generation?: string }): NacosPreviewReview | undefined {
  const now = Date.now()
  prune(now)
  const review = reviews.get(id)
  if (!review || review.expiresAt <= now) return undefined
  if (expected?.owner !== undefined && review.owner !== expected.owner) return undefined
  if (expected?.connectionId !== undefined && review.connectionId !== expected.connectionId) return undefined
  if (expected?.generation !== undefined && review.generation !== expected.generation) return undefined
  return review
}

/** 仅测试隔离用：清空缓存。 */
export function clearNacosPreviewReviews(): void {
  reviews.clear()
}