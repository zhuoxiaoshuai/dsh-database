import type { ColumnValueMeta, SqlColumnOrigin } from '../shared/workbench.ts'

export type ColumnInfoRow = { label: string; value: string }

export type ColumnInfoField = {
  name?: string
  type?: string
  nullable?: boolean
  key?: string
  comment?: string
  sensitive?: boolean
}

export type ColumnInfoInput = {
  name: string
  field?: ColumnInfoField | null
  meta?: ColumnValueMeta
  origin?: SqlColumnOrigin | null
  comment?: string
}

export function formatType(field?: ColumnInfoField | null, meta?: ColumnValueMeta): string {
  const base = (field?.type || meta?.type || '').trim()
  if (base) {
    if (meta && meta.precision != null && !base.includes('(')) {
      return `${base}(${meta.precision}${meta.scale != null ? `,${meta.scale}` : ''})`
    }
    return base
  }
  return (meta?.kind || '').trim()
}

function sourceText(origin: SqlColumnOrigin | null | undefined, name: string): string {
  if (!origin) return ''
  return [origin.schema, origin.table, origin.column || name].filter(Boolean).join('.')
}

/** 列头信息卡片的只读视图数据：按「列名、类型、来源、注释、属性」固定顺序产出，缺项自动省略。 */
export function columnInfoRows({ name, field, meta, origin, comment }: ColumnInfoInput): ColumnInfoRow[] {
  const rows: ColumnInfoRow[] = [{ label: '列名', value: name }]
  const type = formatType(field, meta)
  if (type) rows.push({ label: '类型', value: type })
  const source = sourceText(origin, name)
  if (source) rows.push({ label: '来源', value: source })
  const note = (comment || field?.comment || '').trim()
  if (note) rows.push({ label: '注释', value: note })
  const attrs: string[] = []
  if (field?.key) attrs.push(field.key.toUpperCase() === 'PRI' ? '主键' : field.key)
  if (typeof field?.nullable === 'boolean') attrs.push(field.nullable ? '可空' : '非空')
  if (field?.sensitive) attrs.push('敏感')
  if (meta?.capabilities) attrs.push(meta.capabilities.writable ? '可写' : '只读')
  if (attrs.length) rows.push({ label: '属性', value: attrs.join(' · ') })
  return rows
}