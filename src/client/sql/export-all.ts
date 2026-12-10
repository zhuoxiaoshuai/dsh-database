import type { Result } from '../../shared/workbench.ts'

/** 全量导出的行上限：达到后立即停止，并在文件与界面标注截断。 */
export const EXPORT_ALL_MAX_ROWS = 50_000
/** 分页次数兜底：防止服务端异常返回「永远还有下一页」时无限拉取。 */
export const EXPORT_ALL_MAX_PAGES = 500

export interface CollectAllPagesInput {
  /** 拉取指定页（0 起）；返回值必须带 columns / rows / truncated / elapsedMs。 */
  fetchPage(pageIndex: number): Promise<Result>
  maxRows?: number
  maxPages?: number
  signal?: AbortSignal
  /** 每拉完一页回调一次：已累计行数 + 本页页码。 */
  onProgress?(rowsRead: number, pageIndex: number): void
}

export interface CollectAllPagesResult {
  /** 列名取第一页，后续页只追加行。 */
  columns: string[]
  rows: Result['rows']
  truncated: boolean
  pages: number
  /** 各页服务端耗时累加，不包含网络等待。 */
  elapsedMs: number
}

/** 取消语义统一成 name === 'AbortError' 的错误，调用方用 isAbortError 判定即可。 */
function abortError(reason: unknown): Error {
  if (reason instanceof Error) return reason
  const error = new Error('已取消导出')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal.reason)
}

/**
 * 沿现有分页结果源逐页收集，直到行上限、页上限或最后一页。
 * 只负责取数与合并，不负责导出格式；取消时抛 AbortError，绝不返回半截数据。
 */
export async function collectAllPages(input: CollectAllPagesInput): Promise<CollectAllPagesResult> {
  const maxRows = Math.max(0, input.maxRows ?? EXPORT_ALL_MAX_ROWS)
  const maxPages = Math.max(1, input.maxPages ?? EXPORT_ALL_MAX_PAGES)
  const rows: Result['rows'] = []
  let columns: string[] = []
  let pages = 0
  let elapsedMs = 0
  let truncated = false
  let stopped = false

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    throwIfAborted(input.signal)
    const page = await input.fetchPage(pageIndex)
    throwIfAborted(input.signal)

    pages += 1
    elapsedMs += Math.max(0, Number(page.elapsedMs) || 0)
    // 列结构严格取第一页，避免后续页返回空列时把表头覆盖掉。
    if (pageIndex === 0) columns = [...page.columns]

    const remaining = Math.max(0, maxRows - rows.length)
    const take = Math.min(page.rows.length, remaining)
    for (let index = 0; index < take; index += 1) rows.push(page.rows[index])
    input.onProgress?.(rows.length, pageIndex)

    if (rows.length >= maxRows) {
      // 行上限命中：只有确实还有未收集的数据时才标记截断（恰好取完最后一页不算）。
      truncated = take < page.rows.length
        || page.truncated === true
      stopped = true
      break
    }
    if (!page.rows.length) {
      // 空页不能再继续翻：保持服务端已声明的截断标记，不静默丢数据。
      truncated = page.truncated === true
      stopped = true
      break
    }
    if (page.paged !== true) {
      // 非自动分页结果只有一页；服务端标记的 truncated 仍要保留到导出文件里。
      truncated = page.truncated === true
      stopped = true
      break
    }
    if (page.truncated !== true) {
      // 自动分页且当前页没有「还有下一页」标记，说明已到最后一页。
      stopped = true
      break
    }
  }

  // 页上限兜底：能走到循环末尾说明每页都宣称还有下一页，数据必然不完整。
  if (!stopped) truncated = true

  return { columns, rows, truncated, pages, elapsedMs }
}
