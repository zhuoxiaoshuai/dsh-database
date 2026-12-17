/**
 * 查询列表与详情栏的纯展示逻辑：状态角标、涉及表文案、SQL 预览裁行。
 * 与宿主回执字段一一对应，不在这里拼装新语义，便于单测覆盖。
 */
export type QueryStatusChip = { label: string; tone: 'normal' | 'merged' | 'warn' }

export function queryStatusChip(row: { schema?: string; mergedFrom?: string[]; lineageAmbiguous?: boolean }): QueryStatusChip {
  if (!row.schema) return { label: '未归属', tone: 'warn' }
  if (row.mergedFrom?.length) return { label: '合并结果', tone: 'merged' }
  if (row.lineageAmbiguous) return { label: '血缘不明确', tone: 'warn' }
  return { label: '普通', tone: 'normal' }
}

export function queryTablesText(tables: string[] | undefined): string {
  return tables?.length ? tables.join('、') : ''
}

/** 查询列表「上下文」列：保存时所属库优先，缺失时回落到当前库，再拼数据源短名。 */
export function queryContextText(row: { schema?: string }, fallbackSchema: string, dialectTag: string): string {
  return `${row.schema || fallbackSchema || '—'} · ${dialectTag}`
}

export const SQL_PREVIEW_MAX_LINES = 8

export function sqlPreviewLines(sql: string | undefined, maxLines = SQL_PREVIEW_MAX_LINES): string[] {
  return (sql || '').replace(/\r\n?/g, '\n').split('\n').slice(0, maxLines)
}