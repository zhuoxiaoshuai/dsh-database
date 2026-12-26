import type { DialectCapabilities } from '../shared/dialect-capabilities.ts'
import type { CatalogResult } from '../shared/workbench.ts'

export const MAX_STRUCTURE_STEPS = 20
export const MAX_INDEX_COLUMNS = 16
export const TABLE_COMMENT_KEY = 'table-comment'

export type CheckOperator = 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte'
export type ConstraintKind = 'primary' | 'unique' | 'foreign' | 'check'
export type ChangeKind = 'new' | 'edit' | 'drop'
export type ChangeCategory = 'column' | 'index' | 'constraint' | 'tableComment'

export type ColumnSnapshot = {
  name: string
  type: string
  nullable: boolean
  comment: string
  defaultValue: unknown
  extra: string
  identity: boolean
  generated: boolean
  collation: string
  keyTag: string
}

export type ColumnDraft = {
  key: string
  name: string
  type: string
  nullable: boolean
  comment: string
  defaultValue: string
  extra: string
  identity: boolean
  blockedReason: string
  original?: ColumnSnapshot
  deleted: boolean
}

export type IndexSnapshot = { name: string; unique: boolean; columns: string[] }

export type IndexDraft = {
  key: string
  name: string
  unique: boolean
  columns: string[]
  original?: IndexSnapshot
  deleted: boolean
}

export type ConstraintSnapshot = {
  name: string
  type: ConstraintKind
  columns: string[]
  referencedTable: string
  referencedColumns: string[]
  expression: string
  deleteRule: string
}

export type ConstraintDraft = {
  key: string
  name: string
  type: ConstraintKind
  columns: string[]
  referencedTable: string
  referencedColumns: string[]
  checkColumn: string
  checkOperator: CheckOperator
  checkValue: string
  rawExpression: string
  original?: ConstraintSnapshot
  deleted: boolean
}

export type StructureDraft = {
  mode?: 'maintain' | 'create'
  table: string
  columns: ColumnDraft[]
  indexes: IndexDraft[]
  constraints: ConstraintDraft[]
  indexesEditable: boolean
  indexesReason: string
  constraintsEditable: boolean
  constraintsReason: string
  tableComment: string
  originalTableComment: string
  tableCommentEditable: boolean
  tableCommentReason: string
  inlineColumnComment: boolean
  columnCommentEditable: boolean
  columnDefaultEditable: boolean
  columnExtraEditable: boolean
  columnRenameEditable: boolean
  defaultColumnType: string
  seq: number
}

export type StructureChange = {
  key: string
  category: ChangeCategory
  kind: ChangeKind
  label: string
  summary: string
  destructive: boolean
}

export const STRUCTURE_CHANGE_LABELS: Record<ChangeKind, string> = { new: '新增', edit: '修改', drop: '删除' }
export const CONSTRAINT_KIND_LABELS: Record<ConstraintKind, string> = { primary: '主键', unique: '唯一约束', foreign: '外键', check: '检查约束' }

export type CompiledOperation = {
  changeKey: string
  operation: Record<string, unknown>
}

export type CompiledChange = {
  change: StructureChange
  operationIndexes: number[]
}

export type CompileResult = {
  operations: CompiledOperation[]
  changes: CompiledChange[]
  errors: string[]
}

export type CreateDraftInput = {
  table: string
  metadata?: CatalogResult | null
  capabilities: DialectCapabilities
  tableComment?: string | null
  tableCommentReason?: string
}

export type CreateTableDraftInput = {
  table?: string
  capabilities: DialectCapabilities
}

const CHECK_OPERATORS = new Set<CheckOperator>(['eq', 'ne', 'gt', 'lt', 'gte', 'lte'])
const CHECK_VALUE = /^-?\d+(?:\.\d+)?$/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

const text = (value: unknown) => value == null ? '' : String(value)
const nameKey = (value: string) => value.trim().toLowerCase()

function flag(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const raw = text(value).trim().toLowerCase()
  return !!raw && !['0', 'n', 'no', 'false', 'off', 'none'].includes(raw)
}

function nullableValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  return flag(value)
}

function identityValue(row: Record<string, unknown>, extra: string): boolean {
  if (row.identity !== undefined && row.identity !== null && row.identity !== '') return flag(row.identity)
  if (/auto_increment/i.test(extra)) return true
  // Oracle 把 identity 放在 extra/identity_column 里，值通常为 YES。
  return /^yes$/i.test(extra.trim())
}

function generatedValue(row: Record<string, unknown>, extra: string): boolean {
  if (flag(row.generated) || flag(row.virtualColumn) || flag(row.virtual_column)) return true
  if (/^yes$/i.test(text(row.virtual_column ?? row.virtualColumn).trim())) return true
  const stripped = extra.replace(/default_generated/ig, '')
  return /generated/i.test(stripped)
}

const EXTRA_AUTO_INCREMENT = 'auto_increment'
const EXTRA_ON_UPDATE = 'on update CURRENT_TIMESTAMP'

/** 把方言原始 Extra 归一成下拉可编辑的三种状态；带 DEFAULT_GENERATED 的默认表达式不算额外属性。 */
export function normalizeColumnExtra(extra: string): string {
  const raw = text(extra)
  if (/on\s+update\s+current_timestamp/i.test(raw)) return EXTRA_ON_UPDATE
  if (/auto_increment/i.test(raw)) return EXTRA_AUTO_INCREMENT
  if (/default_generated/i.test(raw)) return ''
  return raw.trim()
}

function hasUnsupportedExtra(extra: string): boolean {
  const remaining = text(extra)
    .replace(/auto_increment/ig, '')
    .replace(/default_generated/ig, '')
    .replace(/on\s+update\s+current_timestamp(?:\(\d+\))?/ig, '')
    .trim()
  return !!remaining
}

function columnBlockedReason(capabilities: DialectCapabilities, extra: string, generated: boolean): string {
  if (capabilities.supportsAlterColumn === false) return '此数据源不支持直接修改字段。'
  if (generated) return '生成列暂不支持可视化修改。'
  if (/invisible/i.test(extra)) return '含不可见列属性，暂不支持可视化修改。'
  if (/on\s+update/i.test(extra) && capabilities.supportsColumnExtra !== true) return '含 ON UPDATE 属性，暂不支持可视化修改。'
  if (hasUnsupportedExtra(extra)) return '含其它额外属性，暂不支持可视化修改。'
  return ''
}

function normalizeDefaultText(value: unknown): string {
  if (value === undefined || value === null) return ''
  return String(value)
}

function sectionState(section: unknown, label: string, supported: boolean): { editable: boolean; reason: string } {
  if (!supported) return { editable: false, reason: `此数据源不支持${label}维护。` }
  if (!section || typeof section !== 'object') return { editable: false, reason: `未读取到${label}信息。` }
  const payload = section as { status?: unknown; reason?: unknown; truncated?: unknown }
  if (payload.status !== 'actual') return { editable: false, reason: text(payload.reason) || `${label}信息不可用。` }
  if (payload.truncated === true) return { editable: false, reason: `${label}信息不完整，已禁用编辑。` }
  return { editable: true, reason: '' }
}

function snapshotColumn(row: Record<string, unknown>): ColumnSnapshot {
  const extra = text(row.extra)
  const keyTag = text(row.key || row.columnKey).trim().toUpperCase()
  return {
    name: text(row.name),
    type: text(row.type).trim(),
    nullable: nullableValue(row.nullable),
    comment: text(row.comment),
    defaultValue: row.defaultValue,
    extra,
    identity: identityValue(row, extra),
    generated: generatedValue(row, extra),
    collation: text(row.collation),
    keyTag: keyTag === 'PRI' || keyTag === 'UNI' || keyTag === 'MUL' ? keyTag : '',
  }
}

function constraintType(value: unknown): ConstraintKind | undefined {
  const raw = text(value).toLowerCase()
  if (raw === 'primary' || raw === 'primary key') return 'primary'
  if (raw === 'unique' || raw === 'unique key') return 'unique'
  if (raw === 'foreign' || raw === 'foreign key') return 'foreign'
  if (raw === 'check') return 'check'
  return undefined
}

function constraintSnapshot(row: Record<string, unknown>): ConstraintSnapshot | undefined {
  const type = constraintType(row.type)
  const name = text(row.name).trim()
  if (!type || !name) return undefined
  const referencedColumns = text(row.referencedColumn) ? [text(row.referencedColumn)] : []
  return {
    name,
    type,
    columns: Array.isArray(row.columns) ? row.columns.map(item => text(item)).filter(Boolean) : [],
    referencedTable: text(row.referencedTable),
    referencedColumns,
    expression: text(row.expression ?? row.searchCondition),
    deleteRule: text(row.deleteRule),
  }
}

function indexSnapshot(row: Record<string, unknown>): IndexSnapshot | undefined {
  const name = text(row.name).trim()
  if (!name) return undefined
  const type = text(row.type).toUpperCase()
  if (type === 'PRIMARY' || name.toUpperCase() === 'PRIMARY') return undefined
  return {
    name,
    unique: row.unique === true || type === 'UNIQUE',
    columns: Array.isArray(row.columns) ? row.columns.map(item => text(item)).filter(Boolean) : [],
  }
}

export function createStructureDraft(input: CreateDraftInput): StructureDraft {
  const { table, metadata, capabilities } = input
  const capInline = capabilities.inlineColumnComment === true
  const columnCommentEditable = capInline || capabilities.supportsColumnComment === true

  let seq = 1
  const columns: ColumnDraft[] = []
  for (const raw of metadata?.columns || []) {
    const snapshot = snapshotColumn(raw as Record<string, unknown>)
    if (!snapshot.name) continue
    const blockedReason = columnBlockedReason(capabilities, snapshot.extra, snapshot.generated)
    columns.push({
      key: `col:${snapshot.name}`,
      name: snapshot.name,
      type: snapshot.type,
      nullable: snapshot.nullable,
      comment: snapshot.comment,
      defaultValue: normalizeDefaultText(snapshot.defaultValue),
      extra: normalizeColumnExtra(snapshot.extra),
      identity: snapshot.identity,
      blockedReason,
      original: snapshot,
      deleted: false,
    })
  }

  const indexState = sectionState(metadata?.indexes, '索引', true)
  const indexes: IndexDraft[] = []
  for (const raw of indexState.editable ? (metadata?.indexes?.values || []) : []) {
    const snapshot = indexSnapshot(raw as Record<string, unknown>)
    if (!snapshot) continue
    indexes.push({
      key: `idx:${snapshot.name}`,
      name: snapshot.name,
      unique: snapshot.unique,
      columns: [...snapshot.columns],
      original: snapshot,
      deleted: false,
    })
  }
  if (!indexState.editable) {
    for (const raw of metadata?.indexes?.values || []) {
      const snapshot = indexSnapshot(raw as Record<string, unknown>)
      if (!snapshot) continue
      indexes.push({
        key: `idx:${snapshot.name}`,
        name: snapshot.name,
        unique: snapshot.unique,
        columns: [...snapshot.columns],
        original: snapshot,
        deleted: false,
      })
    }
  }

  const constraintState = sectionState(
    metadata?.constraints,
    '约束',
    capabilities.supportsConstraints !== false,
  )
  const indexNames = new Set(indexes.filter(row => row.original).map(row => nameKey(row.name)))
  const constraints: ConstraintDraft[] = []
  for (const raw of metadata?.constraints?.values || []) {
    const snapshot = constraintSnapshot(raw as Record<string, unknown>)
    if (!snapshot) continue
    if (snapshot.type === 'unique' && indexNames.has(nameKey(snapshot.name))) continue
    constraints.push({
      key: `con:${snapshot.name}`,
      name: snapshot.name,
      type: snapshot.type,
      columns: [...snapshot.columns],
      referencedTable: snapshot.referencedTable,
      referencedColumns: [...snapshot.referencedColumns],
      checkColumn: '',
      checkOperator: 'gte',
      checkValue: '0',
      rawExpression: snapshot.expression,
      original: snapshot,
      deleted: false,
    })
  }

  const supportedTableComment = capabilities.supportsTableComment !== false
  const commentAvailable = input.tableComment !== undefined && input.tableComment !== null
  const tableCommentEditable = supportedTableComment && commentAvailable
  const tableCommentReason = !supportedTableComment
    ? '此数据源不支持表注释。'
    : commentAvailable ? '' : (input.tableCommentReason || '未能读取当前表注释。')

  return {
    mode: 'maintain',
    table,
    columns,
    indexes,
    constraints,
    indexesEditable: indexState.editable,
    indexesReason: indexState.reason,
    constraintsEditable: constraintState.editable,
    constraintsReason: constraintState.reason,
    tableComment: commentAvailable ? text(input.tableComment) : '',
    originalTableComment: commentAvailable ? text(input.tableComment) : '',
    tableCommentEditable,
    tableCommentReason,
    inlineColumnComment: capInline,
    columnCommentEditable,
    columnDefaultEditable: capabilities.supportsColumnDefaultEdit === true,
    columnExtraEditable: capabilities.supportsColumnExtra === true,
    columnRenameEditable: capabilities.supportsColumnRename === true,
    defaultColumnType: text(capabilities.defaultColumnType),
    seq,
  }
}

function defaultCreatedAtType(capabilities: DialectCapabilities): string {
  if (capabilities.id === 'postgresql') return 'timestamp'
  if (capabilities.id === 'oracle' || capabilities.id === 'oceanbase-oracle') return 'TIMESTAMP'
  if (capabilities.id === 'sqlserver') return 'datetime2'
  if (capabilities.id === 'sqlite') return 'TEXT'
  return 'datetime'
}

export function createTableDraft(input: CreateTableDraftInput): StructureDraft {
  const { capabilities } = input
  const capInline = capabilities.inlineColumnComment === true
  const columnCommentEditable = capInline || capabilities.supportsColumnComment === true
  const supportedTableComment = capabilities.supportsTableComment !== false
  const primaryType = text(capabilities.defaultPrimaryKeyType) || text(capabilities.defaultColumnType) || 'bigint'
  const columns: ColumnDraft[] = [
    {
      key: 'new-col-1',
      name: 'id',
      type: primaryType,
      nullable: false,
      comment: '',
      defaultValue: '',
      extra: capabilities.supportsColumnExtra === true ? EXTRA_AUTO_INCREMENT : '',
      identity: true,
      blockedReason: '',
      deleted: false,
    },
    {
      key: 'new-col-2',
      name: 'created_at',
      type: defaultCreatedAtType(capabilities),
      nullable: false,
      comment: '',
      defaultValue: '',
      extra: '',
      identity: false,
      blockedReason: '',
      deleted: false,
    },
  ]
  const constraints: ConstraintDraft[] = [{
    key: 'new-con-3',
    name: 'PRIMARY',
    type: 'primary',
    columns: ['id'],
    referencedTable: '',
    referencedColumns: [],
    checkColumn: '',
    checkOperator: 'gte',
    checkValue: '0',
    rawExpression: '',
    deleted: false,
  }]
  return {
    mode: 'create',
    table: text(input.table),
    columns,
    indexes: [],
    constraints,
    indexesEditable: true,
    indexesReason: '',
    // 新建表的主键直接写入 CREATE TABLE；非主键约束的入口仍由编辑器的方言能力控制显隐。
    constraintsEditable: true,
    constraintsReason: '',
    tableComment: '',
    originalTableComment: '',
    tableCommentEditable: supportedTableComment,
    tableCommentReason: supportedTableComment ? '' : '此数据源不支持表注释。',
    inlineColumnComment: capInline,
    columnCommentEditable,
    columnDefaultEditable: capabilities.supportsColumnDefaultEdit === true,
    columnExtraEditable: capabilities.supportsColumnExtra === true,
    columnRenameEditable: true,
    defaultColumnType: text(capabilities.defaultColumnType),
    seq: 4,
  }
}

export function updateTableNameDraft(draft: StructureDraft, value: string): StructureDraft {
  if (draft.mode !== 'create' || draft.table === value) return draft
  return { ...draft, table: value }
}

function bump(draft: StructureDraft): number {
  const value = draft.seq
  return value + 1
}

export function addColumnDraft(draft: StructureDraft): { draft: StructureDraft; key: string } {
  const key = `new-col-${draft.seq}`
  const column: ColumnDraft = {
    key,
    name: '',
    type: draft.defaultColumnType,
    nullable: true,
    comment: '',
    defaultValue: '',
    extra: '',
    identity: false,
    blockedReason: '',
    deleted: false,
  }
  return { draft: { ...draft, columns: [...draft.columns, column], seq: bump(draft) }, key }
}

export function updateColumnDraft(
  draft: StructureDraft,
  key: string,
  patch: Partial<Pick<ColumnDraft, 'name' | 'type' | 'nullable' | 'comment' | 'defaultValue' | 'extra'>>,
): StructureDraft {
  const target = draft.columns.find(column => column.key === key)
  const canRename = !!target && (!target.original || draft.columnRenameEditable)
  const oldName = target ? target.name.trim() : ''
  const nextName = target && canRename ? (patch.name ?? target.name).trim() : oldName
  const rename = !!target && canRename && oldName && nextName && nameKey(oldName) !== nameKey(nextName)
  const columns = draft.columns.map(column => {
    if (column.key !== key) return column
    const original = column.original
    const defaultValue = patch.defaultValue ?? column.defaultValue
    const nextExtra = patch.extra ?? column.extra
    return {
      ...column,
      name: (column.original && !draft.columnRenameEditable) ? column.name : (patch.name ?? column.name),
      type: patch.type ?? column.type,
      nullable: patch.nullable ?? column.nullable,
      comment: draft.columnCommentEditable ? (patch.comment ?? column.comment) : column.comment,
      defaultValue: (!original || draft.columnDefaultEditable) ? defaultValue : column.defaultValue,
      extra: (!original || draft.columnExtraEditable) ? nextExtra : column.extra,
      identity: (!original || draft.columnExtraEditable)
        ? (patch.extra !== undefined ? nextExtra === EXTRA_AUTO_INCREMENT : column.identity)
        : column.identity,
    }
  })
  if (!rename) return { ...draft, columns }
  const replace = (value: string) => nameKey(value) === nameKey(oldName) ? nextName : value
  return {
    ...draft,
    columns,
    indexes: draft.indexes.map(index => index.columns.some(column => nameKey(column) === nameKey(oldName))
      ? {
          ...index,
          columns: index.columns.map(replace),
          ...(index.original && index.original.columns.some(column => nameKey(column) === nameKey(oldName))
            ? { original: { ...index.original, columns: index.original.columns.map(replace) } }
            : {}),
        }
      : index),
    constraints: draft.constraints.map(constraint => constraint.columns.some(column => nameKey(column) === nameKey(oldName)) || (constraint.checkColumn && nameKey(constraint.checkColumn) === nameKey(oldName))
      ? {
          ...constraint,
          columns: constraint.columns.map(replace),
          checkColumn: constraint.checkColumn && nameKey(constraint.checkColumn) === nameKey(oldName) ? nextName : constraint.checkColumn,
          ...(constraint.original && constraint.original.columns.some(column => nameKey(column) === nameKey(oldName))
            ? { original: { ...constraint.original, columns: constraint.original.columns.map(replace) } }
            : {}),
        }
      : constraint),
  }
}

export function dropColumnDraft(draft: StructureDraft, key: string): StructureDraft {
  const target = draft.columns.find(column => column.key === key)
  if (!target) return draft
  const columns = draft.columns.flatMap(column => {
    if (column.key !== key) return [column]
    if (!column.original) return []
    return [{ ...column, deleted: true }]
  })
  if (draft.mode !== 'create' || target.original || !target.name.trim()) return { ...draft, columns }
  const dropped = nameKey(target.name)
  const indexes = draft.indexes.flatMap(index => {
    if (index.original || !index.columns.some(column => nameKey(column) === dropped)) return [index]
    const remaining = index.columns.filter(column => nameKey(column) !== dropped)
    return remaining.length ? [{ ...index, columns: remaining }] : []
  })
  const constraints = draft.constraints.flatMap(constraint => {
    if (constraint.original || !constraint.columns.some(column => nameKey(column) === dropped)) return [constraint]
    const remaining = constraint.columns.filter(column => nameKey(column) !== dropped)
    return remaining.length ? [{ ...constraint, columns: remaining }] : []
  })
  return { ...draft, columns, indexes, constraints }
}

export function addIndexDraft(draft: StructureDraft): { draft: StructureDraft; key: string } {
  const key = `new-idx-${draft.seq}`
  const index: IndexDraft = { key, name: '', unique: false, columns: [], deleted: false }
  return { draft: { ...draft, indexes: [...draft.indexes, index], seq: bump(draft) }, key }
}

export function updateIndexDraft(
  draft: StructureDraft,
  key: string,
  patch: Partial<Pick<IndexDraft, 'name' | 'unique' | 'columns'>>,
): StructureDraft {
  return {
    ...draft,
    indexes: draft.indexes.map(index => {
      if (index.key !== key) return index
      return {
        ...index,
        name: patch.name ?? index.name,
        unique: patch.unique ?? index.unique,
        columns: patch.columns ? [...patch.columns] : index.columns,
      }
    }),
  }
}

export function dropIndexDraft(draft: StructureDraft, key: string): StructureDraft {
  return {
    ...draft,
    indexes: draft.indexes.flatMap(index => {
      if (index.key !== key) return [index]
      if (!index.original) return []
      return [{ ...index, deleted: true }]
    }),
  }
}

export function addConstraintDraft(
  draft: StructureDraft,
  type: ConstraintKind = 'unique',
  defaultColumn = '',
): { draft: StructureDraft; key: string } {
  const key = `new-con-${draft.seq}`
  const constraint: ConstraintDraft = {
    key,
    name: '',
    type,
    columns: [],
    referencedTable: '',
    referencedColumns: [],
    checkColumn: defaultColumn,
    checkOperator: 'gte',
    checkValue: '0',
    rawExpression: '',
    deleted: false,
  }
  return { draft: { ...draft, constraints: [...draft.constraints, constraint], seq: bump(draft) }, key }
}

export function updateConstraintDraft(
  draft: StructureDraft,
  key: string,
  patch: Partial<Pick<ConstraintDraft,
    'name' | 'type' | 'columns' | 'referencedTable' | 'referencedColumns' |
    'checkColumn' | 'checkOperator' | 'checkValue'>>,
): StructureDraft {
  return {
    ...draft,
    constraints: draft.constraints.map(constraint => {
      if (constraint.key !== key) return constraint
      return {
        ...constraint,
        name: patch.name ?? constraint.name,
        type: patch.type ?? constraint.type,
        columns: patch.columns ? [...patch.columns] : constraint.columns,
        referencedTable: patch.referencedTable ?? constraint.referencedTable,
        referencedColumns: patch.referencedColumns ? [...patch.referencedColumns] : constraint.referencedColumns,
        checkColumn: patch.checkColumn ?? constraint.checkColumn,
        checkOperator: patch.checkOperator && CHECK_OPERATORS.has(patch.checkOperator)
          ? patch.checkOperator : constraint.checkOperator,
        checkValue: patch.checkValue ?? constraint.checkValue,
      }
    }),
  }
}

export function dropConstraintDraft(draft: StructureDraft, key: string): StructureDraft {
  return {
    ...draft,
    constraints: draft.constraints.flatMap(constraint => {
      if (constraint.key !== key) return [constraint]
      if (!constraint.original) return []
      return [{ ...constraint, deleted: true }]
    }),
  }
}

export function updateTableCommentDraft(draft: StructureDraft, value: string): StructureDraft {
  if (!draft.tableCommentEditable) return draft
  return { ...draft, tableComment: value }
}

export function undoStructureItem(draft: StructureDraft, key: string): StructureDraft {
  if (key === TABLE_COMMENT_KEY) return { ...draft, tableComment: draft.originalTableComment }
  const column = draft.columns.find(row => row.key === key)
  if (column) {
    if (!column.original) return { ...draft, columns: draft.columns.filter(row => row.key !== key) }
    return {
      ...draft,
      columns: draft.columns.map(row => row.key !== key ? row : {
        ...row,
        name: column.original!.name,
        type: column.original!.type,
        nullable: column.original!.nullable,
        comment: column.original!.comment,
        defaultValue: normalizeDefaultText(column.original!.defaultValue),
        extra: normalizeColumnExtra(column.original!.extra),
        identity: column.original!.identity,
        deleted: false,
      }),
    }
  }
  const index = draft.indexes.find(row => row.key === key)
  if (index) {
    if (!index.original) return { ...draft, indexes: draft.indexes.filter(row => row.key !== key) }
    return {
      ...draft,
      indexes: draft.indexes.map(row => row.key !== key ? row : {
        ...row, name: index.original!.name, unique: index.original!.unique,
        columns: [...index.original!.columns], deleted: false,
      }),
    }
  }
  const constraint = draft.constraints.find(row => row.key === key)
  if (constraint) {
    if (!constraint.original) return { ...draft, constraints: draft.constraints.filter(row => row.key !== key) }
    return {
      ...draft,
      constraints: draft.constraints.map(row => row.key !== key ? row : {
        ...row,
        name: constraint.original!.name,
        type: constraint.original!.type,
        columns: [...constraint.original!.columns],
        referencedTable: constraint.original!.referencedTable,
        referencedColumns: [...constraint.original!.referencedColumns],
        deleted: false,
      }),
    }
  }
  return draft
}

export function validateIdentifier(value: string, label: string): string {
  const name = value.trim()
  if (!name) return `请输入${label}。`
  if (CONTROL_CHARS.test(name)) return `${label}不能包含控制字符。`
  return ''
}

export function createTableNameError(draft: StructureDraft, existingTableNames: readonly string[] = []): string {
  const error = validateIdentifier(draft.table, '表名称')
  if (error) return error
  const needle = nameKey(draft.table)
  if (existingTableNames.some(name => nameKey(name) === needle)) return `已存在同名表 ${draft.table.trim()}`
  return ''
}

export function renameTableNameError(currentTable: string, nextTable: string, existingTableNames: readonly string[] = []): string {
  const error = validateIdentifier(nextTable, '表名称')
  if (error) return error
  const next = nextTable.trim()
  if (next === currentTable.trim()) return '新表名与当前表名相同。'
  const needle = nameKey(next)
  const currentKey = nameKey(currentTable)
  if (existingTableNames.some(name => {
    const key = nameKey(name)
    return key === needle && key !== currentKey
  })) return `已存在同名表 ${next}`
  return ''
}

export const TABLE_COMMENT_MAX_LENGTH = 4000

export function tableCommentValueError(value: string): string {
  if (value.includes('\0')) return '注释不能包含空字符。'
  if (value.length > TABLE_COMMENT_MAX_LENGTH) return `注释内容最多 ${TABLE_COMMENT_MAX_LENGTH} 个字符。`
  return ''
}

export function columnChanged(column: ColumnDraft): boolean {
  if (!column.original) return true
  return column.name.trim() !== column.original.name
    || column.type.trim() !== column.original.type
    || column.nullable !== column.original.nullable
    || column.comment !== column.original.comment
    || column.defaultValue.trim() !== normalizeDefaultText(column.original.defaultValue).trim()
    || column.extra !== normalizeColumnExtra(column.original.extra)
}

export function indexChanged(index: IndexDraft): boolean {
  if (!index.original) return !index.deleted
  if (index.deleted) return true
  return index.name.trim() !== index.original.name
    || index.unique !== index.original.unique
    || nameKey(index.columns.join('\u0000')) !== nameKey(index.original.columns.join('\u0000'))
}

export function constraintChanged(constraint: ConstraintDraft): boolean {
  if (!constraint.original) return !constraint.deleted
  if (constraint.deleted) return true
  const original = constraint.original
  return constraint.name.trim() !== original.name
    || constraint.type !== original.type
    || nameKey(constraint.columns.join('\u0000')) !== nameKey(original.columns.join('\u0000'))
    || (constraint.type === 'foreign' && (
      constraint.referencedTable.trim() !== original.referencedTable
      || nameKey(constraint.referencedColumns.join('\u0000')) !== nameKey(original.referencedColumns.join('\u0000'))
    ))
}

function columnNameUnique(draft: StructureDraft, column: ColumnDraft, name: string): boolean {
  const needle = nameKey(name)
  return !draft.columns.some(row => row.key !== column.key && !row.deleted && nameKey(row.name) === needle)
}

export function columnDraftError(draft: StructureDraft, column: ColumnDraft): string {
  if (column.deleted) return ''
  if (column.original) {
    if (column.blockedReason && columnChanged(column)) return column.blockedReason
    if (column.name.trim() !== column.original.name) {
      if (!draft.columnRenameEditable) return '此数据源暂不支持修改字段名称。'
      const nameError = validateIdentifier(column.name, '字段名称')
      if (nameError) return nameError
      if (!columnNameUnique(draft, column, column.name)) return `字段「${column.name.trim()}」已存在。`
    }
    return ''
  }
  const nameError = validateIdentifier(column.name, '字段名称')
  if (nameError) return nameError
  if (!columnNameUnique(draft, column, column.name)) return `字段「${column.name.trim()}」已存在。`
  const typeError = validateIdentifier(column.type, '字段类型')
  if (typeError) return typeError
  if (column.defaultValue.length > 4000 || column.defaultValue.includes('\0')) return '默认值无效或过长。'
  if (column.extra && !draft.columnExtraEditable) return '当前无法编辑 Extra。'
  return ''
}

function activeColumnNames(draft: StructureDraft): Set<string> {
  return new Set(draft.columns.filter(column => !column.deleted && column.name.trim()).map(column => nameKey(column.name)))
}

function objectNameTaken(draft: StructureDraft, key: string, name: string, allowPrimarySelf = false): boolean {
  const needle = nameKey(name)
  if (!needle) return false
  if (needle === 'primary' && !allowPrimarySelf) return true
  return draft.indexes.some(row => row.key !== key && !row.deleted && nameKey(row.name) === needle)
    || draft.constraints.some(row => row.key !== key && !row.deleted && nameKey(row.name) === needle)
}

export function indexDraftError(draft: StructureDraft, index: IndexDraft): string {
  if (index.deleted) return ''
  const nameError = validateIdentifier(index.name, '索引名称')
  if (nameError) return nameError
  if (objectNameTaken(draft, index.key, index.name)) return `索引或约束「${index.name.trim()}」已存在。`
  if (!index.columns.length) return '至少选择一个索引字段。'
  if (index.columns.length > MAX_INDEX_COLUMNS) return `索引最多选择 ${MAX_INDEX_COLUMNS} 个字段。`
  if (new Set(index.columns.map(nameKey)).size !== index.columns.length) return '索引字段不能重复。'
  const columns = activeColumnNames(draft)
  const missing = index.columns.find(column => !columns.has(nameKey(column)))
  if (missing) return `索引字段「${missing}」不存在或已删除。`
  return ''
}

export function constraintDraftError(draft: StructureDraft, constraint: ConstraintDraft): string {
  if (constraint.deleted) return ''
  if (constraint.original && constraint.type === 'check' && constraintChanged(constraint)) return '检查约束暂不支持修改，请删除后重新添加。'
  if (constraint.type === 'primary') {
    if (draft.constraints.some(row => row.key !== constraint.key && !row.deleted && row.type === 'primary')) {
      return '只能定义一个主键约束。'
    }
  }
  const nameError = validateIdentifier(constraint.type === 'primary' ? 'PRIMARY' : constraint.name, '约束名称')
  if (nameError) return nameError
  const allowPrimarySelf = constraint.type === 'primary' && nameKey(constraint.name) === 'primary'
  if (objectNameTaken(draft, constraint.key, constraint.name, allowPrimarySelf)) return `索引或约束「${constraint.name.trim()}」已存在。`
  if (!constraint.columns.length) return '至少选择一个约束字段。'
  if (constraint.columns.length > MAX_INDEX_COLUMNS) return `约束最多选择 ${MAX_INDEX_COLUMNS} 个字段。`
  if (new Set(constraint.columns.map(nameKey)).size !== constraint.columns.length) return '约束字段不能重复。'
  const columns = activeColumnNames(draft)
  const missing = constraint.columns.find(column => !columns.has(nameKey(column)))
  if (missing) return `约束字段「${missing}」不存在或已删除。`
  if (constraint.type === 'foreign') {
    const tableError = validateIdentifier(constraint.referencedTable, '引用表名称')
    if (tableError) return tableError
    if (!constraint.referencedColumns.length) return '请输入引用字段。'
    if (constraint.referencedColumns.length !== constraint.columns.length) return '引用字段数量必须与被引用字段数量一致。'
    const refError = constraint.referencedColumns.map(value => validateIdentifier(value, '引用字段')).find(Boolean)
    if (refError) return refError
  }
  if (constraint.type === 'check') {
    if (!constraint.checkColumn || !columns.has(nameKey(constraint.checkColumn))) return '选择有效的检查字段。'
    if (!CHECK_OPERATORS.has(constraint.checkOperator)) return '检查运算符无效。'
    if (!CHECK_VALUE.test(constraint.checkValue.trim())) return '检查值仅支持精确数字。'
  }
  return ''
}

/* ===== 字段 KEY 快捷编辑（主键 / 单列索引） ===== */

export type ColumnKeyTag = '' | 'PRI' | 'UNI' | 'MUL'

export type ColumnKeyInfo = { tag: ColumnKeyTag; editable: boolean; reason: string }

function activePrimaryConstraint(draft: StructureDraft): ConstraintDraft | undefined {
  return draft.constraints.find(constraint => !constraint.deleted && constraint.type === 'primary')
}

function singleColumnIndexes(draft: StructureDraft, name: string): IndexDraft[] {
  const needle = nameKey(name)
  if (!needle) return []
  return draft.indexes.filter(index => !index.deleted && index.columns.length === 1 && nameKey(index.columns[0]) === needle)
}

export function columnKeyInfo(draft: StructureDraft, column: ColumnDraft): ColumnKeyInfo {
  if (column.deleted) return { tag: '', editable: false, reason: '' }
  const primary = activePrimaryConstraint(draft)
  const hasName = !!column.name.trim()
  if (primary && primary.columns.some(name => nameKey(name) === nameKey(column.name))) {
    const single = primary.columns.length === 1
    const editable = draft.constraintsEditable && single && hasName && (!column.original || !column.blockedReason)
    return {
      tag: 'PRI',
      editable,
      reason: !draft.constraintsEditable ? draft.constraintsReason : !single ? '复合主键请在约束页签编辑' : !hasName ? '请先填写字段名' : column.blockedReason,
    }
  }
  const singles = singleColumnIndexes(draft, column.name)
  if (singles.length === 1) {
    const editable = draft.indexesEditable && hasName && (!column.original || !column.blockedReason)
    return {
      tag: singles[0].unique ? 'UNI' : 'MUL',
      editable,
      reason: !draft.indexesEditable ? draft.indexesReason : !hasName ? '请先填写字段名' : column.blockedReason,
    }
  }
  if (singles.length > 1) {
    return { tag: 'MUL', editable: false, reason: '存在多个单列索引，请在索引页签编辑' }
  }
  const covered = draft.indexes.some(index => !index.deleted && index.columns.some(name => nameKey(name) === nameKey(column.name)))
    || draft.constraints.some(constraint => !constraint.deleted && constraint.type === 'unique' && constraint.columns.some(name => nameKey(name) === nameKey(column.name)))
  const editable = draft.indexesEditable && draft.constraintsEditable && hasName && (!column.original || !column.blockedReason)
  return {
    tag: covered ? 'MUL' : '',
    editable,
    reason: !draft.indexesEditable ? draft.indexesReason : !draft.constraintsEditable ? draft.constraintsReason : !hasName ? '请先填写字段名' : column.blockedReason,
  }
}

function generatedIndexName(draft: StructureDraft, base: string): string {
  let candidate = base
  let sequence = 2
  while (objectNameTaken(draft, '', candidate) || draft.columns.some(column => !column.deleted && nameKey(column.name) === nameKey(candidate))) {
    candidate = `${base}_${sequence}`
    sequence += 1
  }
  return candidate
}

/** 字段 KEY 下拉的唯一写入口：PRI 改主键，UNI/MUL 改该字段独占的单列索引。 */
export function setColumnKeyTag(draft: StructureDraft, columnKey: string, tag: ColumnKeyTag): StructureDraft {
  const column = draft.columns.find(row => row.key === columnKey)
  if (!column || column.deleted) return draft
  const name = column.name.trim()
  if (!name) return draft
  const current = columnKeyInfo(draft, column)
  if (!current.editable || current.tag === tag) return draft
  const primary = activePrimaryConstraint(draft)
  const isPrimary = primary && primary.columns.some(item => nameKey(item) === nameKey(name))

  if (tag === 'PRI') {
    if (!draft.constraintsEditable) return draft
    if (primary) {
      if (primary.columns.length !== 1) return draft
      return updateConstraintDraft(draft, primary.key, { columns: [name] })
    }
    const next = addConstraintDraft(draft, 'primary', name)
    return updateConstraintDraft(next.draft, next.key, { name: 'PRIMARY', columns: [name] })
  }

  // 先把字段从主键中移除（仅当主键只有这一个字段时才允许走出 PRI）。
  let next = draft
  if (isPrimary && primary) {
    if (!draft.constraintsEditable || primary.columns.length !== 1) return draft
    next = dropConstraintDraft(draft, primary.key)
  }
  const singles = singleColumnIndexes(next, name)
  if (tag === '') {
    if (singles.length === 1) {
      if (!next.indexesEditable) return draft
      next = dropIndexDraft(next, singles[0].key)
    }
    return next
  }
  if (!next.indexesEditable) return draft
  if (singles.length === 1) {
    return updateIndexDraft(next, singles[0].key, { unique: tag === 'UNI' })
  }
  const created = addIndexDraft(next)
  return updateIndexDraft(created.draft, created.key, {
    name: generatedIndexName(next, `${tag === 'UNI' ? 'uk' : 'idx'}_${name.replace(/[^A-Za-z0-9_]/g, '_')}`),
    unique: tag === 'UNI',
    columns: [name],
  })
}

export type ColumnRowState = '' | 'new' | 'edit' | 'drop'

/** 给行内编辑用的字段状态：KEY 快捷修改也算字段被改过。 */
export function columnRowState(draft: StructureDraft, column: ColumnDraft): ColumnRowState {
  if (!column.original) return column.deleted ? '' : 'new'
  if (column.deleted) return 'drop'
  return columnChanged(column) || columnKeyInfo(draft, column).tag !== (column.original.keyTag || '') ? 'edit' : ''
}

export function tableCommentError(draft: StructureDraft): string {
  if (draft.tableCommentEditable) return ''
  if (draft.tableComment !== draft.originalTableComment) return draft.tableCommentReason || '当前无法编辑表注释。'
  return ''
}

function createTableDraftErrors(draft: StructureDraft): string[] {
  const errors: string[] = []
  const tableError = validateIdentifier(draft.table, '表名称')
  if (tableError) errors.push(tableError)
  const activeColumns = draft.columns.filter(column => !column.deleted)
  if (!activeColumns.length) errors.push('至少添加一个字段。')
  else if (activeColumns.length > 100) errors.push('一次最多创建 100 个字段。')
  for (const column of draft.columns) {
    const error = columnDraftError(draft, column)
    if (error && !errors.includes(error)) errors.push(error)
  }
  for (const index of draft.indexes) {
    const error = indexDraftError(draft, index)
    if (error && !errors.includes(error)) errors.push(error)
  }
  for (const constraint of draft.constraints) {
    const error = constraintDraftError(draft, constraint)
    if (error && !errors.includes(error)) errors.push(error)
  }
  if (draft.constraints.filter(constraint => !constraint.deleted && constraint.type === 'primary').length > 1
    && !errors.includes('只能定义一个主键约束。')) {
    errors.push('只能定义一个主键约束。')
  }
  const commentError = tableCommentError(draft)
  if (commentError && !errors.includes(commentError)) errors.push(commentError)
  return [...new Set(errors)]
}

export function structureErrors(draft: StructureDraft): string[] {
  if (draft.mode === 'create') return createTableDraftErrors(draft)
  const errors: string[] = []
  const activeColumns = draft.columns.filter(column => !column.deleted)
  if (!activeColumns.length) errors.push('至少保留一个字段。')
  for (const column of draft.columns) {
    const error = columnDraftError(draft, column)
    if (error && !errors.includes(error)) errors.push(error)
  }
  for (const index of draft.indexes) {
    const changed = indexChanged(index)
    if (!draft.indexesEditable && changed) {
      const message = draft.indexesReason || '当前无法编辑索引。'
      if (!errors.includes(message)) errors.push(message)
      break
    }
    if (index.original && !changed) continue
    const error = indexDraftError(draft, index)
    if (error && !errors.includes(error)) errors.push(error)
  }
  for (const constraint of draft.constraints) {
    const changed = constraintChanged(constraint)
    if (!draft.constraintsEditable && changed) {
      const message = draft.constraintsReason || '当前无法编辑约束。'
      if (!errors.includes(message)) errors.push(message)
      break
    }
    if (constraint.original && !changed) continue
    const error = constraintDraftError(draft, constraint)
    if (error && !errors.includes(error)) errors.push(error)
  }
  const commentError = tableCommentError(draft)
  if (commentError && !errors.includes(commentError)) errors.push(commentError)

  for (const column of draft.columns) {
    if (!column.deleted || !column.original) continue
    const current = column.name.trim() || column.original.name
    const name = nameKey(current)
    const index = draft.indexes.find(row => !row.deleted && row.columns.some(item => nameKey(item) === name))
    if (index) errors.push(`字段「${current}」仍被索引「${index.name}」引用，请先移除该索引。`)
    const constraint = draft.constraints.find(row => !row.deleted && row.columns.some(item => nameKey(item) === name))
    if (constraint) errors.push(`字段「${current}」仍被约束「${constraint.name}」引用，请先移除该约束。`)
  }
  return [...new Set(errors)]
}

function shortText(value: string, limit = 36): string {
  const textValue = value.replace(/\s+/g, ' ').trim()
  if (!textValue) return '（空）'
  return textValue.length > limit ? `${textValue.slice(0, limit)}…` : textValue
}

export function columnAttributeTags(column: ColumnDraft): string[] {
  const tags: string[] = []
  const original = column.original
  if (!original) return tags
  if (original.identity) tags.push('自增')
  if (original.generated) tags.push('生成列')
  if (original.collation) tags.push(`排序规则 ${original.collation}`)
  if (original.defaultValue !== undefined && original.defaultValue !== null) tags.push(`默认 ${shortText(text(original.defaultValue), 20)}`)
  else if (column.identity && !original.identity) tags.push('自增')
  return tags
}

function columnChangeSummary(kind: ChangeKind, column: ColumnDraft): string {
  const nullable = column.nullable ? '可空' : '非空'
  if (kind === 'new') {
    return `${column.type || '未设置类型'} · ${nullable}${column.comment ? ` · 备注 ${shortText(column.comment)}` : ''}`
  }
  if (!column.original) return ''
  if (kind === 'drop') {
    return `${column.original.type} · ${column.original.nullable ? '可空' : '非空'}${column.original.comment ? ` · 备注 ${shortText(column.original.comment)}` : ''}`
  }
  const parts: string[] = []
  if (column.name.trim() !== column.original.name) parts.push(`名称 ${column.original.name} → ${column.name.trim() || '（空）'}`)
  if (column.type.trim() !== column.original.type) parts.push(`类型 ${column.original.type} → ${column.type.trim()}`)
  if (column.nullable !== column.original.nullable) parts.push(`${column.original.nullable ? '可空' : '非空'} → ${nullable}`)
  const originalDefault = normalizeDefaultText(column.original.defaultValue).trim()
  if (column.defaultValue.trim() !== originalDefault) parts.push(`默认值 ${originalDefault || '无'} → ${column.defaultValue.trim() || '无'}`)
  const originalExtra = normalizeColumnExtra(column.original.extra)
  if (column.extra !== originalExtra) parts.push(`Extra ${originalExtra || '无'} → ${column.extra || '无'}`)
  if (column.comment !== column.original.comment) parts.push(`备注 ${shortText(column.original.comment, 18)} → ${shortText(column.comment, 18)}`)
  return parts.join('；')
}

function indexChangeSummary(index: IndexDraft): string {
  return `${index.unique ? '唯一索引' : '普通索引'} (${index.columns.join(', ')})`
}

function indexEditSummary(index: IndexDraft): string {
  const original = index.original
  if (!original) return indexChangeSummary(index)
  const parts: string[] = []
  if (index.name.trim() !== original.name) parts.push(`名称 ${original.name} → ${index.name.trim()}`)
  if (index.unique !== original.unique) parts.push(index.unique ? '改为唯一索引' : '改为普通索引')
  if (index.columns.join(',') !== original.columns.join(',')) parts.push(`字段 (${original.columns.join(', ')}) → (${index.columns.join(', ')})`)
  return parts.join('；') || indexChangeSummary(index)
}

function constraintEditSummary(constraint: ConstraintDraft): string {
  const original = constraint.original
  if (!original) return constraintChangeSummary(constraint)
  const parts: string[] = []
  if (constraint.name.trim() !== original.name) parts.push(`名称 ${original.name} → ${constraint.name.trim()}`)
  if (constraint.type !== original.type) parts.push('修改约束类型')
  if (constraint.columns.join(',') !== original.columns.join(',')) parts.push(`字段 (${original.columns.join(', ')}) → (${constraint.columns.join(', ')})`)
  return parts.join('；') || constraintChangeSummary(constraint)
}

function checkOperatorSymbol(operator: CheckOperator): string {
  if (operator === 'eq') return '='
  if (operator === 'ne') return '<>'
  if (operator === 'gt') return '>'
  if (operator === 'lt') return '<'
  if (operator === 'gte') return '>='
  return '<='
}

function constraintChangeSummary(constraint: ConstraintDraft): string {
  if (constraint.type === 'foreign') {
    const ref = constraint.referencedTable
      ? ` → ${constraint.referencedTable}${constraint.referencedColumns.length ? ` (${constraint.referencedColumns.join(', ')})` : ''}`
      : ''
    return `外键 (${constraint.columns.join(', ')})${ref}`
  }
  if (constraint.type === 'check') {
    if (constraint.original) return shortText(constraint.rawExpression || constraint.columns.join(', ') || '检查约束', 60)
    return `检查 ${constraint.checkColumn} ${checkOperatorSymbol(constraint.checkOperator)} ${constraint.checkValue}`
  }
  return `${constraint.type === 'primary' ? '主键' : '唯一约束'} (${constraint.columns.join(', ')})`
}

export function structureChanges(draft: StructureDraft): StructureChange[] {
  const changes: StructureChange[] = []
  for (const column of draft.columns) {
    if (!column.original) {
      if (!column.deleted) changes.push({
        key: column.key, category: 'column', kind: 'new', label: column.name || '新字段',
        summary: columnChangeSummary('new', column), destructive: false,
      })
      continue
    }
    if (column.deleted) {
      changes.push({
        key: column.key, category: 'column', kind: 'drop', label: column.original.name,
        summary: columnChangeSummary('drop', column), destructive: true,
      })
    } else if (columnChanged(column)) {
      changes.push({
        key: column.key, category: 'column', kind: 'edit', label: column.original.name,
        summary: columnChangeSummary('edit', column), destructive: true,
      })
    }
  }
  for (const index of draft.indexes) {
    if (!index.original) {
      if (!index.deleted) changes.push({
        key: index.key, category: 'index', kind: 'new', label: index.name || '新索引',
        summary: indexChangeSummary(index), destructive: false,
      })
    } else if (index.deleted) {
      changes.push({
        key: index.key, category: 'index', kind: 'drop', label: index.original.name,
        summary: indexChangeSummary(index), destructive: false,
      })
    } else if (indexChanged(index)) {
      changes.push({
        key: index.key, category: 'index', kind: 'edit', label: index.original.name,
        summary: indexEditSummary(index), destructive: false,
      })
    }
  }
  for (const constraint of draft.constraints) {
    if (!constraint.original) {
      if (!constraint.deleted) changes.push({
        key: constraint.key, category: 'constraint', kind: 'new', label: constraint.name || '新约束',
        summary: constraintChangeSummary(constraint), destructive: false,
      })
    } else if (constraint.deleted) {
      changes.push({
        key: constraint.key, category: 'constraint', kind: 'drop', label: constraint.original.name,
        summary: constraintChangeSummary(constraint), destructive: constraint.original.type === 'primary',
      })
    } else if (constraintChanged(constraint)) {
      changes.push({
        key: constraint.key, category: 'constraint', kind: 'edit', label: constraint.original.name,
        summary: constraintEditSummary(constraint), destructive: constraint.original.type === 'primary',
      })
    }
  }
  if (draft.tableCommentEditable && draft.tableComment !== draft.originalTableComment) {
    changes.push({
      key: TABLE_COMMENT_KEY, category: 'tableComment', kind: 'edit', label: '表注释',
      summary: `${shortText(draft.originalTableComment, 24)} → ${shortText(draft.tableComment, 24)}`,
      destructive: false,
    })
  }
  return changes
}

function constraintOperation(constraint: ConstraintDraft): Record<string, unknown> {
  const operation: Record<string, unknown> = {
    kind: 'addConstraint',
    name: constraint.name.trim(),
    type: constraint.type,
    columns: constraint.columns,
  }
  if (constraint.type === 'foreign') {
    operation.references = {
      table: constraint.referencedTable.trim(),
      columns: constraint.referencedColumns.map(value => value.trim()),
    }
  }
  if (constraint.type === 'check') {
    operation.check = {
      column: constraint.checkColumn,
      operator: constraint.checkOperator,
      value: constraint.checkValue.trim(),
    }
  }
  return operation
}

const DEFAULT_EXPRESSION = /^(?:CURRENT_TIMESTAMP(?:\(\d+\))?|CURRENT_DATE|CURRENT_TIME(?:\(\d+\))?|LOCALTIME(?:\(\d+\))?|LOCALTIMESTAMP(?:\(\d+\))?|NOW(?:\(\d+\))?|UUID\(\))$/i

/** 设计稿默认值输入：空/NULL 表示无默认，引号表示字符串，白名单表达式原样保留，其余按字面量。 */
export function parseColumnDefaultInput(value: string): { default: string | null; defaultExpression?: true } {
  const raw = value.trim()
  if (!raw || /^null$/i.test(raw)) return { default: null }
  if (raw.length >= 2 && ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"')))) {
    const quote = raw[0]
    return { default: raw.slice(1, -1).replaceAll(quote + quote, quote) }
  }
  if (DEFAULT_EXPRESSION.test(raw)) return { default: raw, defaultExpression: true }
  return { default: raw }
}

function applyColumnDefault(definition: Record<string, unknown>, value: string): void {
  const parsed = parseColumnDefaultInput(value)
  if (parsed.default === null) return
  definition.default = parsed.default
  if (parsed.defaultExpression) definition.defaultExpression = true
}

function applyColumnExtra(definition: Record<string, unknown>, column: ColumnDraft): void {
  if (column.extra === EXTRA_ON_UPDATE) definition.extra = column.extra
  if (column.identity) definition.identity = true
}

function compileCreateTableOperations(draft: StructureDraft): CompiledOperation[] {
  const activeColumns = draft.columns.filter(column => !column.deleted)
  const primaryConstraint = draft.constraints.find(constraint => !constraint.deleted && constraint.type === 'primary')
  const activeByKey = new Map(activeColumns.map(column => [nameKey(column.name), column]))
  const primaryNames = primaryConstraint ? primaryConstraint.columns.map(column => nameKey(column)) : []
  const primarySet = new Set(primaryNames)
  const primary = primaryNames.flatMap(name => {
    const column = activeByKey.get(name)
    return column ? [column.name.trim()] : []
  })
  const definitions = activeColumns.map(column => {
    const name = column.name.trim()
    const definition: Record<string, unknown> = {
      name,
      type: column.type.trim(),
      nullable: primarySet.has(nameKey(name)) ? false : column.nullable,
    }
    if (column.identity) definition.identity = true
    if (column.extra === EXTRA_ON_UPDATE) definition.extra = column.extra
    if (column.defaultValue.trim()) applyColumnDefault(definition, column.defaultValue)
    if (draft.inlineColumnComment && column.comment.trim()) definition.comment = column.comment
    return definition
  })
  const operations: CompiledOperation[] = [{
    changeKey: 'create-table',
    operation: { kind: 'createTable', columns: definitions, primary },
  }]
  for (const constraint of draft.constraints) {
    if (constraint.deleted || constraint.original || constraint.type === 'primary') continue
    operations.push({ changeKey: constraint.key, operation: constraintOperation(constraint) })
  }
  for (const index of draft.indexes) {
    if (index.deleted || index.original) continue
    operations.push({
      changeKey: index.key,
      operation: {
        kind: 'addIndex',
        name: index.name.trim(),
        columns: index.columns,
        unique: index.unique,
      },
    })
  }
  if (!draft.inlineColumnComment && draft.columnCommentEditable) {
    for (const column of activeColumns) {
      if (!column.comment.trim()) continue
      operations.push({
        changeKey: column.key,
        operation: { kind: 'columnComment', name: column.name.trim(), comment: column.comment },
      })
    }
  }
  if (draft.tableCommentEditable && draft.tableComment.trim()) {
    operations.push({ changeKey: TABLE_COMMENT_KEY, operation: { kind: 'comment', comment: draft.tableComment } })
  }
  return operations
}

export function compileStructureDraft(draft: StructureDraft): CompileResult {
  const errors = structureErrors(draft)
  const changes = structureChanges(draft)
  if (errors.length) return { operations: [], changes: [], errors }

  if (draft.mode === 'create') {
    const operations = compileCreateTableOperations(draft)
    if (operations.length > MAX_STRUCTURE_STEPS) {
      return {
        operations: [],
        changes: [],
        errors: [`一次最多预览 ${MAX_STRUCTURE_STEPS} 个结构变更步骤，当前需要 ${operations.length} 步。`],
      }
    }
    return { operations, changes: [], errors: [] }
  }

  const operations: CompiledOperation[] = []
  const push = (changeKey: string, operation: Record<string, unknown>) => {
    operations.push({ changeKey, operation })
  }

  for (const constraint of draft.constraints) {
    if (!constraint.original || (!constraint.deleted && !constraintChanged(constraint))) continue
    push(constraint.key, { kind: 'dropConstraint', name: constraint.original.name })
  }
  for (const index of draft.indexes) {
    if (!index.original || (!index.deleted && !indexChanged(index))) continue
    push(index.key, { kind: 'dropIndex', name: index.original.name })
  }
  for (const column of draft.columns) {
    if (!column.original || !column.deleted) continue
    push(column.key, { kind: 'dropColumn', name: column.original.name })
  }
  for (const column of draft.columns) {
    if (column.original || column.deleted) continue
    const name = column.name.trim()
    const definition: Record<string, unknown> = {
      name,
      type: column.type.trim(),
      nullable: column.nullable,
    }
    if (draft.inlineColumnComment) definition.comment = column.comment
    if (column.defaultValue.trim()) applyColumnDefault(definition, column.defaultValue)
    applyColumnExtra(definition, column)
    push(column.key, { kind: 'addColumn', column: definition })
    if (!draft.inlineColumnComment && draft.columnCommentEditable && column.comment.trim()) {
      push(column.key, { kind: 'columnComment', name, comment: column.comment })
    }
  }
  for (const column of draft.columns) {
    if (!column.original || column.deleted) continue
    if (!columnChanged(column)) continue
    const name = column.name.trim()
    if (name !== column.original.name) {
      push(column.key, { kind: 'renameColumn', name: column.original.name, rename: name })
    }
    const typeChanged = column.type.trim() !== column.original.type
    const nullableChanged = column.nullable !== column.original.nullable
    const commentChanged = column.comment !== column.original.comment
    const defaultChanged = column.defaultValue.trim() !== normalizeDefaultText(column.original.defaultValue).trim()
    const extraChanged = column.extra !== normalizeColumnExtra(column.original.extra)
    const definition: Record<string, unknown> = {
      name,
      type: column.type.trim(),
      nullable: column.nullable,
    }
    if (defaultChanged) {
      const parsed = parseColumnDefaultInput(column.defaultValue)
      definition.default = parsed.default
      if (parsed.defaultExpression) definition.defaultExpression = true
    }
    if (extraChanged) {
      definition.extra = column.extra
      definition.identity = column.extra === EXTRA_AUTO_INCREMENT
    }
    if (draft.inlineColumnComment) {
      definition.comment = column.comment
      push(column.key, { kind: 'modifyColumn', column: definition })
    } else {
      if (typeChanged || nullableChanged || defaultChanged || extraChanged) {
        push(column.key, { kind: 'modifyColumn', column: definition })
      }
      if (commentChanged && draft.columnCommentEditable) {
        push(column.key, { kind: 'columnComment', name, comment: column.comment })
      }
    }
  }

  for (const index of draft.indexes) {
    if (index.deleted) continue
    if (index.original && !indexChanged(index)) continue
    push(index.key, {
      kind: 'addIndex',
      name: index.name.trim(),
      columns: index.columns,
      unique: index.unique,
    })
  }
  for (const constraint of draft.constraints) {
    if (constraint.deleted) continue
    if (constraint.original && !constraintChanged(constraint)) continue
    push(constraint.key, constraintOperation(constraint))
  }
  if (draft.tableCommentEditable && draft.tableComment !== draft.originalTableComment) {
    push(TABLE_COMMENT_KEY, { kind: 'comment', comment: draft.tableComment })
  }

  if (operations.length > MAX_STRUCTURE_STEPS) {
    return {
      operations: [],
      changes: [],
      errors: [`一次最多预览 ${MAX_STRUCTURE_STEPS} 个结构变更步骤，当前需要 ${operations.length} 步。`],
    }
  }

  const changeByKey = new Map(changes.map(change => [change.key, change]))
  const order: string[] = []
  const operationIndexes = new Map<string, number[]>()
  operations.forEach((entry, index) => {
    if (!operationIndexes.has(entry.changeKey)) {
      order.push(entry.changeKey)
      operationIndexes.set(entry.changeKey, [])
    }
    operationIndexes.get(entry.changeKey)!.push(index)
  })
  const compiledChanges: CompiledChange[] = order.flatMap(key => {
    const change = changeByKey.get(key)
    if (!change) return []
    return [{ change, operationIndexes: operationIndexes.get(key) || [] }]
  })
  return { operations, changes: compiledChanges, errors: [] }
}

export function compiledOperationSqlMap(
  compiled: CompiledChange[],
  steps: readonly { sql?: unknown }[] | undefined,
): Map<string, string[]> {
  const result = new Map<string, string[]>()
  for (const item of compiled) {
    const sql = item.operationIndexes
      .map(index => text(steps?.[index]?.sql).trim())
      .filter(Boolean)
    result.set(item.change.key, sql)
  }
  return result
}

export type StructureSqlMode = 'combined' | 'split'

export type StructureSqlModes = {
  /** 合并成一条可执行语句；不支持合并或只有一条时为拆分结果 */
  combined: string
  /** 按步骤拆成多条语句，每条都以分号结尾 */
  split: string
  /** 原始步骤数 */
  statementCount: number
  /** 默认展示形态的语句数（可合并时为 1） */
  combinedCount: number
  /** 当前方言是否支持把同表 ALTER TABLE 步骤合成一条 */
  canCombine: boolean
}

function normalizeSqlStatement(value: unknown): string {
  const sql = text(value).trim()
  if (!sql) return ''
  return sql.endsWith(';') ? sql : `${sql};`
}

const SQL_IDENTIFIER = '(`(?:[^`]|``)+`|[A-Za-z0-9_$]+)'
const unquoteIdentifier = (value: string) => value.startsWith('`') ? value.slice(1, -1).replaceAll('``', '`') : value
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function mysqlClauseMentions(clause: string, name: string): boolean {
  const escaped = escapeRegExp(name)
  const quoted = '`' + name.replaceAll('`', '``') + '`'
  return new RegExp('(?:' + escapeRegExp(quoted) + '|(?<![A-Za-z0-9_$])' + escaped + '(?![A-Za-z0-9_$]))', 'i').test(clause)
}

/**
 * MySQL 单条 ALTER TABLE 中同一字段/索引/约束被多次改写，或改名的同时其它子句引用该字段时，
 * 服务端会按整体语句解析并可能报 Unknown column；这类组合必须回退为拆分多条，保证可直接执行。
 */
function mysqlAlterClausesCanCombine(clauses: readonly string[]): boolean {
  const seenKeys = new Set<string>()
  const renamed: string[] = []
  const clauseMeta: { clause: string; isRename: boolean }[] = []
  let hasAddKey = false
  let hasDropKey = false
  for (const clause of clauses) {
    const keys: string[] = []
    let isRename = false
    const rename = new RegExp(`^RENAME\\s+COLUMN\\s+${SQL_IDENTIFIER}\\s+TO\\s+${SQL_IDENTIFIER}$`, 'i').exec(clause)
    const addIndex = new RegExp(`^ADD\\s+(?:UNIQUE\\s+)?INDEX\\s+${SQL_IDENTIFIER}(?=\\s|$)`, 'i').exec(clause)
    const dropIndex = new RegExp(`^DROP\\s+(?:UNIQUE\\s+)?INDEX\\s+${SQL_IDENTIFIER}(?=\\s|$)`, 'i').exec(clause)
    const addConstraint = new RegExp(`^ADD\\s+CONSTRAINT\\s+${SQL_IDENTIFIER}(?=\\s|$)`, 'i').exec(clause)
    const dropConstraint = new RegExp(`^DROP\\s+(?:FOREIGN\\s+KEY|CHECK|CONSTRAINT)\\s+${SQL_IDENTIFIER}(?=\\s|$)`, 'i').exec(clause)
    const addPrimaryOrForeign = /^ADD\s+(?:PRIMARY\s+KEY|FOREIGN\s+KEY|CHECK)\b/i.exec(clause)
    const dropPrimary = /^DROP\s+PRIMARY\s+KEY\b/i.exec(clause)
    const addOrModifyColumn = new RegExp(`^(?:ADD|MODIFY)\\s+(?:COLUMN\\s+)?${SQL_IDENTIFIER}(?=\\s|$)`, 'i').exec(clause)
    const dropColumn = new RegExp(`^DROP\\s+COLUMN\\s+${SQL_IDENTIFIER}(?=\\s|$)`, 'i').exec(clause)

    if (rename) {
      const oldName = unquoteIdentifier(rename[1])
      const nextName = unquoteIdentifier(rename[2])
      keys.push(`column:${oldName}`, `column:${nextName}`)
      renamed.push(oldName, nextName)
      isRename = true
    } else if (addIndex) {
      keys.push(`key:${unquoteIdentifier(addIndex[1])}`)
      hasAddKey = true
    } else if (dropIndex) {
      keys.push(`key:${unquoteIdentifier(dropIndex[1])}`)
      hasDropKey = true
    } else if (addConstraint) {
      keys.push(`key:${unquoteIdentifier(addConstraint[1])}`)
      hasAddKey = true
    } else if (dropConstraint) {
      keys.push(`key:${unquoteIdentifier(dropConstraint[1])}`)
      hasDropKey = true
    } else if (addPrimaryOrForeign) {
      keys.push(`key:${addPrimaryOrForeign[0].replace(/\s+/g, ' ').toUpperCase()}`)
      hasAddKey = true
    } else if (dropPrimary) {
      keys.push('key:PRIMARY KEY')
      hasDropKey = true
    } else if (addOrModifyColumn) {
      keys.push(`column:${unquoteIdentifier(addOrModifyColumn[1])}`)
    } else if (dropColumn) {
      keys.push(`column:${unquoteIdentifier(dropColumn[1])}`)
    }
    if (keys.some(key => seenKeys.has(key))) return false
    for (const key of keys) seenKeys.add(key)
    clauseMeta.push({ clause, isRename })
  }
  if (hasAddKey && hasDropKey) return false
  if (renamed.length) {
    for (const entry of clauseMeta) {
      if (entry.isRename || /^COMMENT\s*=/i.test(entry.clause)) continue
      if (renamed.some(name => mysqlClauseMentions(entry.clause, name))) return false
    }
  }
  return true
}

/** 把多条 DDL 整理成可直接执行、可合并/拆分复制的形态。 */
export function structureSqlModes(statements: readonly unknown[], dialect = ''): StructureSqlModes {
  const splitList = statements.map(normalizeSqlStatement).filter(Boolean)
  const split = splitList.join('\n')
  let combined = split
  let canCombine = false
  if (dialect === 'mysql' && splitList.length > 1) {
    const parsed = splitList.map(statement => /^ALTER TABLE ([^\s;]+) ([\s\S]+);$/.exec(statement))
    const target = parsed[0]?.[1]
    if (target && parsed.every(match => match?.[1] === target)) {
      const clauses = parsed.map(match => match![2])
      if (mysqlAlterClausesCanCombine(clauses)) {
        combined = `ALTER TABLE ${target}\n  ${clauses.join(',\n  ')};`
        canCombine = true
      }
    }
  }
  return {
    combined,
    split,
    statementCount: splitList.length,
    combinedCount: canCombine ? 1 : splitList.length,
    canCombine,
  }
}

export function draftBaselineIdentity(draft: StructureDraft): string {
  const columns = draft.columns.map(column => column.original
    ? `${column.original.name}:${column.original.type}:${column.original.nullable}:${column.original.comment}:${normalizeDefaultText(column.original.defaultValue)}:${normalizeColumnExtra(column.original.extra)}:${column.original.keyTag}`
    : '').join('|')
  const indexes = draft.indexes.map(index => index.original
    ? `${index.original.name}:${index.original.unique ? 1 : 0}:${index.original.columns.join(',')}`
    : '').join('|')
  const constraints = draft.constraints.map(constraint => constraint.original
    ? `${constraint.original.name}:${constraint.original.type}:${constraint.original.columns.join(',')}`
    : '').join('|')
  return `${draft.table}\n${draft.originalTableComment}\n${columns}\n${indexes}\n${constraints}`
}

