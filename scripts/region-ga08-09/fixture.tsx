import React from 'react'
import { createRoot } from 'react-dom/client'
import { SqlWorkspaceTab } from '../../src/client/sql-workspace-tab.tsx'
import { SchemaCache } from '../../src/client/schema/schema-cache.ts'
import '../../src/client/style.css'

// 真实组件 + 真实 style.css；只把宿主桥替换成可控内存实现，便于验证写入与下载。
const params = new URLSearchParams(location.search)
const dark = params.get('theme') === 'dark'
const capOk = params.get('cap') !== 'no'
const COLUMNS = ['id', 'customer_name', 'status', 'amount']
const HIT_ROWS = new Set([2, 5, 9, 14, 21, 30])
let rows: string[][] = Array.from({ length: 40 }, (_, index) => {
  const id = index + 1
  return [String(id), `客户${id}`, HIT_ROWS.has(index) ? '待支付' : index % 2 ? '已完成' : '已发货', (id * 10).toFixed(2)]
})

const capability = {
  source: 'query', id: 'cap-1', schema: 'app', table: 'demo',
  canEnable: capOk, canUpdate: capOk, canInsert: capOk, canDelete: capOk,
  // 真实宿主文案（maintenance-capability.mjs L104），用于验证长原因是否被截断。
  reason: capOk ? '' : '只能维护单条有效 SELECT 结果。',
  primaryKeys: ['id'], resultPrimaryKeys: ['id'], identityColumns: [],
  insertColumns: COLUMNS, updateColumns: ['customer_name', 'status', 'amount'],
  columns: COLUMNS.map(column => ({ resultColumn: column, sourceColumn: column, editable: column !== 'id' })),
}

const maintenanceCalls: string[] = []
const operations: Array<Record<string, unknown>> = []
let sqlCalls = 0
let maintenanceEnabled = false

function applyOperation(operation: Record<string, unknown>): void {
  const kind = operation.kind
  const values = (operation.values || {}) as Record<string, unknown>
  const original = (operation.original || {}) as Record<string, unknown>
  if (kind === 'update') {
    const index = rows.findIndex(row => row[0] === String(original.id))
    if (index >= 0) rows[index] = COLUMNS.map((column, position) => column in values ? String(values[column] ?? '') : rows[index][position])
  } else if (kind === 'insert') {
    rows.push(COLUMNS.map(column => values[column] == null ? '' : String(values[column])))
  } else if (kind === 'delete') {
    rows = rows.filter(row => row[0] !== String(original.id))
  }
}

const result = () => ({ columns: COLUMNS, rows: rows.map(row => [...row]), elapsedMs: 42, truncated: false })

const bridge = {
  mode: 'host',
  tables: () => [],
  catalog: async () => ({ columns: COLUMNS.map(name => ({ name, type: name === 'id' ? 'INT' : 'VARCHAR', primaryKey: name === 'id' })), indexes: { values: [] } }),
  execute: async () => { sqlCalls += 1; return result() },
  maintenance: async (_connection: unknown, input: { kind: string; enabled?: boolean; operation?: Record<string, unknown> }) => {
    maintenanceCalls.push(input.kind)
    if (input.kind === 'capability') return capability
    if (input.kind === 'enable') { maintenanceEnabled = !!input.enabled; return { enabled: maintenanceEnabled } }
    if (input.kind === 'preview') { operations.push(input.operation || {}); return { id: `preview-${operations.length}`, sql: 'preview', params: [] } }
    if (input.kind === 'execute') { applyOperation(operations[operations.length - 1] || {}); return { status: 'success' } }
    if (input.kind === 'reject') return {}
    return {}
  },
}

const connection = { id: 'fixture', generation: 'original', name: 'Fixture', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
const cache = new SchemaCache(bridge.catalog as never, { prewarmTableLimit: 0 })

if (dark) {
  try { localStorage.setItem('dsh-database:theme:v1', JSON.stringify({ version: 1, preference: { paletteId: 'mist-green', mode: 'dark' } })) } catch { /* 本地存储不可用时仍按 db-dark 渲染 */ }
}
const app = document.getElementById('app') as HTMLElement
app.className = `db-workbench${dark ? ' db-dark' : ''}`
createRoot(app).render(<SqlWorkspaceTab
  bridge={bridge as never}
  connection={connection as never}
  schema="app"
  cache={cache}
  onStatus={() => {}}
  schemas={['app']}
  initialSql="SELECT id, customer_name, status, amount FROM demo"
  onSql={() => {}}
  onSavedExperience={() => {}}
  onSchemaChange={() => {}}
/>)

;(window as unknown as Record<string, unknown>).__fixture = {
  get rows() { return rows },
  maintenanceCalls,
  operations,
  get sqlCalls() { return sqlCalls },
  capability,
}
