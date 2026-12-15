import { createHash } from 'node:crypto'

/** 页签草稿快照（O3）：执行正文取自页签草稿，基线只用来记录和核对，不写回会话文档。 */
export type DraftSnapshot = {
  text: string
  /** 草稿基线：执行发起时会话文档的修订号。 */
  baseRevision: number
  /** 执行正文摘要，落执行身份，便于核对记录里的正文就是这份快照。 */
  sqlDigest: string
}

const MAX_SNAPSHOT_BYTES = 512 * 1024

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
}

/**
 * 解析页面提交的草稿快照。
 * 没有 `snapshot` 字段返回 undefined（走旧的文档执行路径）；带了但不合法直接抛错，
 * 不退化成「按文档执行」——那会把用户没同步的草稿悄悄换成旧正文。
 */
export function draftSnapshotOf(value: unknown, binding: { revision: number; generation?: string }): DraftSnapshot | undefined {
  if (value === undefined) return undefined
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : undefined
  if (!input) throw new Error('草稿快照格式无效，请刷新后重试。')
  const text = typeof input.text === 'string' ? input.text : ''
  if (!text.trim()) throw new Error('草稿快照没有可执行正文，请刷新后重试。')
  const baseRevision = input.baseRevision
  if (!Number.isSafeInteger(baseRevision) || (baseRevision as number) < 1) throw new Error('草稿快照缺少基线修订，请刷新后重试。')
  if ((baseRevision as number) > binding.revision) throw new Error('草稿快照基线晚于当前文档，请刷新后重试。')
  const generation = typeof input.connectionGeneration === 'string' ? input.connectionGeneration : ''
  if (binding.generation && generation && generation !== binding.generation) throw new Error('草稿快照来自旧连接代次，请刷新后重试。')
  if (Buffer.byteLength(text, 'utf8') > MAX_SNAPSHOT_BYTES) throw new Error('草稿快照正文超过上限。')
  return { text, baseRevision: baseRevision as number, sqlDigest: digest(text) }
}
