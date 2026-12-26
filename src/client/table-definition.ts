import type { CatalogResult } from '../shared/workbench.ts'

export type TableDefinitionPayload = {
  status?: string
  values?: { ddl?: unknown }[]
  reason?: string
}

export function tableDefinitionPayload(catalog?: CatalogResult): TableDefinitionPayload | undefined {
  const value = catalog?.definition
  if (!value || typeof value !== 'object') return undefined
  return value as TableDefinitionPayload
}

/** 数据库返回的建表定义；只有 status=actual 才视为可用，避免把不可用说明当成 SQL。 */
export function tableDefinitionText(catalog?: CatalogResult): string {
  const payload = tableDefinitionPayload(catalog)
  if (payload?.status !== 'actual') return ''
  return (payload.values || []).map(item => String(item?.ddl ?? '').trim()).filter(Boolean).join('\n\n')
}

export function tableDefinitionReason(catalog?: CatalogResult): string {
  const payload = tableDefinitionPayload(catalog)
  if (!payload) return '当前数据源不提供建表语句。'
  if (payload.status === 'actual') return ''
  return payload.reason || '当前数据源不提供建表语句。'
}

/** 把维护预览的步骤拼成只读 SQL 文本；单步缺分号时补一个，避免相邻语句粘连。 */
export function ddlStepsText(steps?: readonly { sql?: unknown }[]): string {
  return (steps || [])
    .map(step => String(step?.sql ?? '').trim())
    .filter(Boolean)
    .map(sql => /;$/.test(sql) ? sql : `${sql};`)
    .join('\n\n')
}