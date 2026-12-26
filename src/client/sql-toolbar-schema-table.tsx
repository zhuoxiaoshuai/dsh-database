import { useEffect, useState } from 'react'
import { ChevronDown, Database, Table2 } from 'lucide-react'
import { SearchSelect } from './workspace/parts/controls/search-select.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'

// 窄档设计稿只保留 caret，主稿在 caret 左侧还有库/表图标；因此图标按视口宽档位渲染。
const WIDE_PICKER_QUERY = '(min-width: 1025px)'
// 下拉浮层宽度随候选名增长，避免长库名/表名只露一截；超过上限后仍由选项 title 兜底完整名称。
const PICKER_MENU_MIN = 200
const PICKER_MENU_MAX = 360
// 工具栏选择器输入框按当前选中值自适应，设置上限避免挤占右侧动作区。
const PICKER_INPUT_MIN = 88
const PICKER_INPUT_MAX = 168
// 输入框左右内边距 + 清除按钮占位 + 1~2px 余量，保证估算宽度扣掉图标后仍能容纳文字。
const PICKER_INPUT_CHROME = 40

/** 按 12px 等宽字体估算文本宽度：ASCII 约 7.2px，中文等全角字符约 12px。 */
function estimatePickerTextWidth(text: string) {
  let width = 0
  for (const char of text) {
    width += (char.codePointAt(0) ?? 0) > 0x2e80 ? 12 : 7.2
  }
  return width
}

function pickerMenuWidth(options: readonly string[]) {
  let longest = 0
  for (const option of options) longest = Math.max(longest, estimatePickerTextWidth(option))
  // 28px = 菜单左右内边距/边框 + 选项左右内边距 + 4px 估算余量；空候选时回落到最小宽度。
  return Math.round(Math.max(PICKER_MENU_MIN, Math.min(PICKER_MENU_MAX, longest + 28)))
}

function pickerInputWidth(value: string, placeholder: string) {
  const text = value || placeholder
  return Math.round(Math.max(PICKER_INPUT_MIN, Math.min(PICKER_INPUT_MAX, estimatePickerTextWidth(text) + PICKER_INPUT_CHROME)))
}

function useWidePickerIcons() {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(WIDE_PICKER_QUERY).matches)
  useEffect(() => {
    const query = window.matchMedia(WIDE_PICKER_QUERY)
    const sync = () => setWide(query.matches)
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  return wide
}

/** 数据库选择器：由工作区卡头放在运行按钮之后，独立于右侧表结构胶囊。 */
export function SqlSchemaPicker({
  schema,
  schemas,
  onSchemaChange,
  disabled = false,
}: {
  schema: string
  schemas: string[]
  onSchemaChange(schema: string): void
  disabled?: boolean
}) {
  const widePickerIcons = useWidePickerIcons()
  const schemaOptions = !schemas.length && schema
    ? [schema]
    : schemas.includes(schema) || !schema ? schemas : [...schemas, schema]
  const pickerCaret = <ChevronDown className="db-picker-caret" size={10} aria-hidden="true" />
  const schemaMenuWidth = pickerMenuWidth(schemaOptions)
  const schemaInputWidth = widePickerIcons ? pickerInputWidth(schema, '数据库') : undefined
  return <SearchSelect
    value={schema}
    options={schemaOptions}
    onPick={onSchemaChange}
    placeholder="数据库"
    ariaLabel="切换数据库"
    className="db-schema-picker"
    disabled={disabled}
    inputWidth={schemaInputWidth}
    menuWidth={schemaMenuWidth}
    leadingIcon={widePickerIcons ? <Database className="db-picker-icon" size={11} aria-hidden="true" /> : undefined}
    trailingIcon={pickerCaret}
  />
}

/** 表结构选择器：保留在卡头右侧作用域胶囊内，候选随当前库加载。 */
export function SqlTablePicker({
  connection,
  schema,
  cache,
  picked,
  onPickTable,
}: {
  connection: Connection
  schema: string
  cache: SchemaCache
  picked: string
  onPickTable(table: string): void
}) {
  const [, bump] = useState(0)
  const [tablesBusy, setTablesBusy] = useState(false)
  const widePickerIcons = useWidePickerIcons()
  useEffect(() => cache.subscribe(() => bump(n => n + 1)), [cache])
  const loadTables = (refresh = false) => {
    if (!schema || !connection.live) return
    const status = cache.tablesStatus(connection, schema)
    if (!refresh && (status?.status === 'ready' || status?.status === 'loading')) return
    setTablesBusy(true)
    void cache.loadTables(connection, schema, { refresh }).then(() => bump(n => n + 1)).catch(() => {}).finally(() => setTablesBusy(false))
  }
  useEffect(() => {
    if (!schema || !connection.live) return
    const status = cache.tablesStatus(connection, schema)
    if (status?.status === 'ready' || status?.status === 'loading') return
    setTablesBusy(true)
    void cache.loadTables(connection, schema).then(() => bump(n => n + 1)).catch(() => {}).finally(() => setTablesBusy(false))
  }, [cache, connection, schema])
  const tables = cache.tablesSnapshot(connection, schema) || []
  const tableNames = tables.filter(item => item.kind === 'table').map(item => item.name)
  const tablesStatus = cache.tablesStatus(connection, schema)
  const tablesLoading = tablesBusy || tablesStatus?.status === 'loading' || !!tablesStatus?.refreshing
  const pickerCaret = <ChevronDown className="db-picker-caret" size={10} aria-hidden="true" />
  const tableMenuWidth = pickerMenuWidth(tableNames)
  const tableInputWidth = widePickerIcons ? pickerInputWidth(picked, '表结构') : undefined
  return <SearchSelect
    value={picked}
    options={tableNames}
    onPick={onPickTable}
    placeholder="表结构"
    ariaLabel="选择表结构"
    className="db-table-picker"
    inputWidth={tableInputWidth}
    menuWidth={tableMenuWidth}
    onClear={() => onPickTable('')}
    clearLabel="清除表结构"
    loading={tablesLoading}
    onOpen={() => loadTables(tableNames.length === 0)}
    leadingIcon={widePickerIcons ? <Table2 className="db-picker-icon" size={11} aria-hidden="true" /> : undefined}
    trailingIcon={picked ? undefined : pickerCaret}
  />
}