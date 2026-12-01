import { useEffect, useState } from 'react'
import { ChevronDown, Database, Table2 } from 'lucide-react'
import { SearchSelect } from './workspace/parts/controls/search-select.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'

// 窄档设计稿只保留 caret，主稿在 caret 左侧还有库/表图标；因此图标按视口宽档位渲染。
const WIDE_PICKER_QUERY = '(min-width: 1025px)'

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

export function SqlToolbarSchemaTable({
  connection,
  schema,
  schemas,
  cache,
  onSchemaChange,
  picked,
  onPickTable,
}: {
  connection: Connection
  schema: string
  schemas: string[]
  cache: SchemaCache
  onSchemaChange(schema: string): void
  picked: string
  onPickTable(table: string): void
}) {
  const [, bump] = useState(0)
  const [tablesBusy, setTablesBusy] = useState(false)
  const widePickerIcons = useWidePickerIcons()
  const schemaOptions = !schemas.length && schema
    ? [schema]
    : schemas.includes(schema) || !schema ? schemas : [...schemas, schema]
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
  return <>
    <SearchSelect
      value={schema}
      options={schemaOptions}
      onPick={onSchemaChange}
      placeholder="数据库"
      ariaLabel="切换数据库"
      className="db-schema-picker"
      menuWidth={186}
      keysHint={`${schemaOptions.length} 个库 · 输入可过滤`}
      leadingIcon={widePickerIcons ? <Database className="db-picker-icon" size={11} aria-hidden="true" /> : undefined}
      trailingIcon={pickerCaret}
    />
    <SearchSelect
      value={picked}
      options={tableNames}
      onPick={onPickTable}
      placeholder="表结构"
      ariaLabel="选择表结构"
      className="db-table-picker"
      menuWidth={186}
      keysHint="随库加载 · 可搜索"
      emptyLabel="不显示表结构"
      loading={tablesLoading}
      onOpen={() => loadTables(tableNames.length === 0)}
      leadingIcon={widePickerIcons ? <Table2 className="db-picker-icon" size={11} aria-hidden="true" /> : undefined}
      trailingIcon={pickerCaret}
    />
  </>
}
